
const crypto = require("crypto");

const careerCounters = ["career_wins", "career_goals", "career_shots", "career_saves", "career_assists"];
const careerOptional = ["career_since_year", "xp_level", "career_highest_rank", "career_mvp"];
const rankNames = new Set(["Non classé", ...["Bronze","Silver","Gold","Platinum","Diamond","Champion","Grand Champion"].flatMap(t => ["I","II","III"].map(n => t + " " + n)), "Supersonic Legend"]);
function parseCareerImport(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.confirmed !== true ||
      Object.keys(body).some(k => !["confirmed", ...careerCounters, ...careerOptional].includes(k))) return null;
  const validNumber = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000;
  if (careerCounters.some(k => !validNumber(body[k]))) return null;
  const result = Object.fromEntries(careerCounters.map(k => [k, body[k]]));
  for (const k of careerOptional) {
    const value = body[k] ?? null;
    if (value !== null) {
      if (k === "career_highest_rank" ? !rankNames.has(value) :
          k === "career_since_year" ? !Number.isInteger(value) || value < 2015 || value > new Date().getUTCFullYear() :
          !validNumber(value)) return null;
    }
    result[k] = value;
  }
  return result;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const send = (status, data) =>
    res.status(status).json(data);

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return send(405, { error: "Méthode non autorisée." });
  }
  let careerInput = null;
  if (req.method === "POST") {
    const origins = new Set(["https://www.rlfaster.fr", "https://rlfaster.fr"]);
    if (process.env.VERCEL_ENV === "preview") {
      for (const host of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) {
        if (typeof host === "string" && /^[a-z0-9.-]+\.vercel\.app$/i.test(host)) origins.add("https://" + host);
      }
    }
    if (!origins.has(req.headers.origin) || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
      return send(403, { error: "Requête non autorisée." });
    }
    try { careerInput = parseCareerImport(typeof req.body === "string" ? JSON.parse(req.body) : req.body); }
    catch { careerInput = null; }
    if (!careerInput) return send(400, { error: "Vérifie les valeurs de carrière et la confirmation." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return send(500, {
      error: "Configuration serveur manquante."
    });
  }

  const cookies = Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map(c => c.trim().split("="))
      .filter(c => c.length >= 2)
      .map(([key, ...value]) => [key, value.join("=")])
  );

  const sessionToken = cookies.rlfaster_session;

  if (!sessionToken || !/^[a-f0-9]{64}$/i.test(sessionToken)) {
    return send(401, { error: "Connexion Epic requise." });
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(sessionToken)
    .digest("hex");

  try {
    const databaseUrl = supabaseUrl.replace(/\/+$/, "");

    const headers = {
      apikey: supabaseSecret,
      Accept: "application/json"
    };

    // Fonction sécurisée de lecture Supabase
    async function getRows(table, params) {
      const response = await fetch(
        `${databaseUrl}/rest/v1/${table}?${params}`,
        { headers }
      );

      const text = await response.text();

      if (!response.ok) {
        console.error(
          `Erreur ${table}:`,
          response.status,
          text
        );

        throw new Error(`Lecture impossible : ${table}`);
      }

      return text ? JSON.parse(text) : [];
    }

    // Retrouver la session Epic
    const sessionParams = new URLSearchParams({
      select: "epic_account_id",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1"
    });

    const sessions = await getRows(
      "epic_sessions",
      sessionParams
    );

    if (!sessions.length) {
      return send(401, { error: "Session expirée." });
    }

    const accountId = sessions[0].epic_account_id;

    if (req.method === "POST") {
      // The session, not the browser, determines the owner and the baseline time.
      const capturedAt = new Date().toISOString();
      const saved = await fetch(databaseUrl + "/rest/v1/rlfaster_career_imports?on_conflict=epic_account_id", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ ...careerInput, epic_account_id: accountId, captured_at: capturedAt }),
        signal: AbortSignal.timeout(8000)
      });
      if (!saved.ok) {
        console.error("Erreur import carrière :", saved.status);
        return send(502, { error: "Impossible d’enregistrer le relevé de carrière. Réessaie." });
      }
      return send(200, { success: true, captured_at: capturedAt });
    }

    // Historique des matchs : les statistiques globales ne doivent pas être
    // limitées aux 100 dernières parties affichées dans l'interface.
    const matchParams = new URLSearchParams({
      select: [
        "match_guid",
        "playlist_id",
        "arena",
        "team_score",
        "opponent_score",
        "won",
        "goals",
        "shots",
        "assists",
        "saves",
        "touches",
        "demos",
        "ended_at"
      ].join(","),
      epic_account_id: `eq.${accountId}`,
      order: "created_at.desc"
    });

    // Parcourir l'historique par lots pour contourner la limite REST
    // habituelle de 1 000 lignes. Le plafond protège la durée de la fonction.
    async function getPagedRows(table, params, pageSize = 1000, maxRows = 10000) {
      const rows = [];

      for (let offset = 0; offset < maxRows; offset += pageSize) {
        const response = await fetch(
          `${databaseUrl}/rest/v1/${table}?${params}`,
          {
            headers: {
              ...headers,
              "Range-Unit": "items",
              Range: `${offset}-${offset + pageSize - 1}`
            }
          }
        );

        const body = await response.text();

        if (!response.ok) {
          console.error(`Erreur ${table}:`, response.status, body);
          throw new Error(`Lecture impossible : ${table}`);
        }

        const page = body ? JSON.parse(body) : [];
        rows.push(...page);

        if (page.length < pageSize) {
          return { rows, complete: true };
        }
      }

      return { rows, complete: false };
    }

    // Carrière complète
    const careerParams = new URLSearchParams({
      select: "*",
      epic_account_id: `eq.${accountId}`,
      limit: "1"
    });

    // MMR et classements
    const rankParams = new URLSearchParams({
      select: [
        "season_name",
        "playlist_code",
        "playlist_label",
        "rank_name",
        "division",
        "mmr",
        "games_played",
        "win_streak",
        "snapshot_date"
      ].join(","),
      epic_account_id: `eq.${accountId}`,
      order: "snapshot_date.desc.nullslast,id.desc"
    });

    // Ne jamais renvoyer le jeton ni son empreinte. La lecture de son
    // état est facultative et ne doit pas bloquer les autres statistiques.
    const connectorParams = new URLSearchParams({
      select: "expires_at,last_used_at",
      epic_account_id: `eq.${accountId}`,
      limit: "1"
    });
    const liveRankParams = new URLSearchParams({
      select: "playlist_code,rank_tier,rank_name,mmr,observed_at,player_confirmed_unranked_at",
      epic_account_id: `eq.${accountId}`,
      order: "observed_at.desc"
    });
    const [matchResult, careerRows, archivedRanks, connectorRows, liveRanks, importedCareerRows] = await Promise.all([
      getPagedRows("rocket_league_matches", matchParams),
      getRows("rocket_league_profile_snapshots", careerParams),
      getRows("rocket_league_rank_snapshots", rankParams),
      getRows("rocket_league_connector_tokens", connectorParams).catch(() => null),
      getRows("rlfaster_live_ranks", liveRankParams).catch(() => null),
      getRows("rpc/rlfaster_career_progress", new URLSearchParams({ p_account: accountId })).catch(() => null)
    ]);
    const liveModes = new Set((liveRanks || []).map(rank => rank.playlist_code));
    const knownMode = rank => {
      const code = String(rank.playlist_code || "").toLowerCase();
      return ({10:"1v1",11:"2v2",13:"3v3",1:"1v1",2:"2v2",3:"3v3"})[code] || code;
    };
    const modeNames = {"1v1":"Solo","2v2":"Duos","3v3":"Trio"};
    const ranks = (liveRanks || []).map(rank => ({
      ...rank, playlist_label: modeNames[rank.playlist_code],
      rank_tier: rank.player_confirmed_unranked_at ? 0 : rank.rank_tier,
      rank_name: rank.player_confirmed_unranked_at ? "Non classé" : rank.rank_name,
      rank_confirmation: rank.player_confirmed_unranked_at ? "player" : "game_log",
      division: null, snapshot_date: rank.observed_at,
      season_name: null, rank_source: "game_log"
    })).concat(archivedRanks.filter(rank => !liveModes.has(knownMode(rank))).map(rank => ({
      ...rank, rank_source: "archive"
    })));
    const connectorRow = connectorRows && connectorRows[0];
    const connector = connectorRows === null ? { status: "unavailable" } :
      connectorRow ? {
        status: Date.parse(connectorRow.expires_at) > Date.now() ? "active" : "expired",
        expires_at: connectorRow.expires_at,
        last_used_at: connectorRow.last_used_at
      } : { status: "not_configured" };

    const allMatches = matchResult.rows;
    const matches = allMatches.slice(0, 100);
    const archive = careerRows[0] || null;
    const imported = importedCareerRows?.[0] || null;
    // Keep the old season snapshot, if any, separate from the new career data.
    const career = imported ? { ...archive, ...imported, source: "player_import",
      season_snapshot_at: archive?.captured_at ?? null } :
      archive ? { ...archive, source: "archive", season_snapshot_at: archive.captured_at } : null;
    if (career) delete career.epic_account_id;

    // Statistiques calculées sur tout l'historique récupéré.
    const wins = allMatches.filter(m => m.won === true).length;
    const losses = allMatches.filter(m => m.won === false).length;
    const total = allMatches.length;

    const sum = field => allMatches.reduce(
      (value, match) => value + Number(match[field] || 0),
      0
    );

    return send(200, {
      success: true,

      stats: {
        matches: total,
        wins,
        losses,
        winRate: total
          ? Math.round((wins / total) * 100)
          : 0,
        goals: sum("goals"),
        shots: sum("shots"),
        assists: sum("assists"),
        saves: sum("saves"),
        touches: sum("touches"),
        demos: sum("demos"),
        historyComplete: matchResult.complete
      },

      career,
      careerImportAvailable: importedCareerRows !== null,
      ranks,
      rankSyncAvailable: liveRanks !== null,
      matches,
      connector
    });

  } catch (error) {
    console.error("Erreur statistiques :", error.message);

    return send(500, {
      error: "Impossible de récupérer les statistiques."
    });
  }
};
