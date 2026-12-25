const crypto = require("crypto");
const TOKEN_DURATION_MS = 90 * 24 * 60 * 60 * 1000;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return res.status(500).json({ error: "Configuration serveur manquante." });
  }

  // Chaque joueur utilise un jeton personnel créé depuis sa session RLFaster.
  // Le compte Epic est retrouvé côté serveur : il n'est jamais accepté depuis le corps.
  const authorization = req.headers.authorization || "";
  const connectorToken = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";

  if (!/^[a-f0-9]{64}$/i.test(connectorToken)) {
    return res.status(401).json({ error: "Jeton du connecteur invalide." });
  }

  try {
    const databaseUrl = supabaseUrl.replace(/\/+$/, "");
    const headers = {
      apikey: supabaseSecret,
      "Content-Type": "application/json",
      Accept: "application/json"
    };

    const tokenHash = crypto.createHash("sha256").update(connectorToken).digest("hex");
    const tokenParams = new URLSearchParams({
      select: "epic_account_id,expires_at,verified_steam_id",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1"
    });

    const tokenResponse = await fetch(
      `${databaseUrl}/rest/v1/rocket_league_connector_tokens?${tokenParams}`,
      { headers }
    );

    if (!tokenResponse.ok) {
      console.error("Erreur vérification jeton connecteur :", tokenResponse.status);
      return res.status(502).json({ error: "Erreur de vérification du connecteur." });
    }

    const tokenRows = await tokenResponse.json();
    if (!Array.isArray(tokenRows) || tokenRows.length === 0) {
      return res.status(401).json({ error: "Jeton expiré ou révoqué. Reconnecte le connecteur." });
    }

    const accountId = tokenRows[0].epic_account_id;
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ error: "Données invalides." });
    }

    // Refuser explicitement tout identifiant de compte fourni par le client.
    if (Object.prototype.hasOwnProperty.call(body, "epic_account_id")) {
      return res.status(400).json({
        error: "L'identifiant Epic est déterminé par le serveur et ne doit pas être envoyé."
      });
    }

    // Rank observations are separate from match results. Use the same
    // personal token, but verify the local Epic account fingerprint too.
    if (body.kind === "rank_observation") {
      const fields = new Set(["kind","playlist_id","rank_tier","mmr","observed_at","account_fingerprint"]);
      const playlist = { 10: "1v1", 11: "2v2", 13: "3v3" }[body.playlist_id];
      const names = ["Unranked", ...["Bronze","Silver","Gold","Platinum","Diamond","Champion","Grand Champion"].flatMap(t => ["I","II","III"].map(n => t + " " + n)), "Supersonic Legend"];
      const at = Date.parse(body.observed_at);
      const now = Date.now();
      if (Object.keys(body).some(k => !fields.has(k)) || !Number.isInteger(body.playlist_id) || !playlist ||
          !Number.isInteger(body.rank_tier) || body.rank_tier < 0 || body.rank_tier > 22 ||
          !Number.isInteger(body.mmr) || body.mmr < 0 || body.mmr > 5000 ||
          typeof body.observed_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.observed_at) ||
          !Number.isFinite(at) || at > now + 5 * 60000 || at < now - 30 * 86400000 ||
          typeof body.account_fingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(body.account_fingerprint)) {
        return res.status(400).json({ error: "Observation de rang invalide." });
      }
      const identities = [String(accountId).toLowerCase()];
      if (/^[0-9]{17}$/.test(tokenRows[0].verified_steam_id || "")) identities.push("steam:"+tokenRows[0].verified_steam_id);
      const received = Buffer.from(body.account_fingerprint,"hex");
      if (!identities.some(id=>crypto.timingSafeEqual(crypto.createHash("sha256").update(id).digest(),received))) {
        return res.status(403).json({ error: "Le compte Epic ou Steam du jeu ne correspond pas au jeton RLFaster." });
      }
      const saved = await fetch(databaseUrl + "/rest/v1/rpc/rlfaster_store_rank_observation", {
        method: "POST",
        headers,
        body: JSON.stringify({
          p_account: accountId, p_playlist: playlist, p_tier: body.rank_tier,
          p_rank_name: names[body.rank_tier], p_mmr: body.mmr,
          p_observed_at: new Date(at).toISOString()
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!saved.ok) {
        console.error("Erreur enregistrement rang :", saved.status);
        return res.status(502).json({ error: "Impossible de synchroniser le rang." });
      }
      return res.status(200).json({ success: true, updated: await saved.json() === true });
    }

    const {
      match_guid,
      playlist_id,
      arena,
      team_num,
      team_score,
      opponent_score,
      winner_team_num,
      player_score,
      goals,
      shots,
      assists,
      saves,
      touches,
      demos,
      started_at,
      ended_at,
      won
    } = body;

    if (
      typeof match_guid !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(match_guid) ||
      ![0, 1].includes(team_num) ||
      (winner_team_num !== null && winner_team_num !== undefined &&
        ![0, 1].includes(winner_team_num)) ||
      typeof won !== "boolean"
    ) {
      return res.status(400).json({ error: "Identifiants ou données du match invalides." });
    }

    const integerFields = {
      playlist_id, team_score, opponent_score, player_score,
      goals, shots, assists, saves, touches, demos
    };

    for (const [key, value] of Object.entries(integerFields)) {
      if (value !== null && value !== undefined &&
          (!Number.isInteger(value) || value < 0)) {
        return res.status(400).json({ error: "Statistique invalide : " + key });
      }
    }

    const record = {
      epic_account_id: accountId,
      match_guid,
      playlist_id: playlist_id ?? null,
      arena: typeof arena === "string" ? arena : null,
      team_num,
      team_score: team_score ?? 0,
      opponent_score: opponent_score ?? 0,
      winner_team_num: winner_team_num ?? null,
      won,
      player_score: player_score ?? 0,
      goals: goals ?? 0,
      shots: shots ?? 0,
      assists: assists ?? 0,
      saves: saves ?? 0,
      touches: touches ?? 0,
      demos: demos ?? 0,
      started_at: started_at ?? null,
      ended_at: ended_at ?? new Date().toISOString()
    };

    const databaseResponse = await fetch(
      `${databaseUrl}/rest/v1/rocket_league_matches?on_conflict=epic_account_id,match_guid`,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify(record)
      }
    );

    if (!databaseResponse.ok) {
      console.error("Erreur Supabase :", databaseResponse.status,
        await databaseResponse.text());
      return res.status(502).json({ error: "Impossible d'enregistrer le match." });
    }

    // Prolonger la validité de 90 jours après un match accepté, sans
    // modifier le secret conservé sur le PC. Un jeton remplacé ou expiré
    // entre-temps ne peut pas être renouvelé par cette requête.
    const usedAt = new Date();
    const usedAtIso = usedAt.toISOString();
    const expiresAt = new Date(Math.max(
      usedAt.getTime() + TOKEN_DURATION_MS,
      Date.parse(tokenRows[0].expires_at) || 0
    )).toISOString();
    const renewParams = new URLSearchParams({
      epic_account_id: `eq.${accountId}`,
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${usedAtIso}`,
      or: `(last_used_at.is.null,last_used_at.lt.${usedAtIso})`
    });

    try {
      const updateResponse = await fetch(
        `${databaseUrl}/rest/v1/rocket_league_connector_tokens?${renewParams}`,
        {
          method: "PATCH",
          headers: { ...headers, Prefer: "return=minimal" },
          body: JSON.stringify({ last_used_at: usedAtIso, expires_at: expiresAt })
        }
      );
      if (!updateResponse.ok) {
        console.error("Impossible de prolonger le jeton :", updateResponse.status);
      }
    } catch (error) {
      // Un échec du renouvellement ne doit pas faire croire au connecteur
      // que le match, déjà enregistré, a échoué.
      console.error("Renouvellement du jeton impossible :", error.message);
    }

    return res.status(200).json({
      success: true,
      message: "Match enregistré dans RLFaster."
    });
  } catch (error) {
    console.error("Erreur ingestion :", error.message);
    return res.status(500).json({ error: "Erreur interne." });
  }
};
