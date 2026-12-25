const crypto = require("crypto");

const TOKEN_DURATION_SECONDS = 90 * 24 * 60 * 60;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const send = (status, data) => res.status(status).json(data);

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return send(405, { error: "Méthode non autorisée." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return send(500, { error: "Configuration serveur manquante." });
  }

  // Le programme d'installation vérifie son propre jeton, sans le renouveler
  // ni accepter un identifiant Epic fourni par le client.
  if (req.method === "GET") {
    const authorization = req.headers.authorization || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (!/^[a-f0-9]{64}$/i.test(token)) return send(401, { error: "Jeton invalide." });
    try {
      const hash = crypto.createHash("sha256").update(token).digest("hex");
      const params = new URLSearchParams({
        select: "epic_account_id,expires_at,verified_steam_id",
        token_hash: `eq.${hash}`,
        expires_at: `gt.${new Date().toISOString()}`,
        limit: "1"
      });
      const response = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/rest/v1/rocket_league_connector_tokens?${params}`, {
        headers: { apikey: supabaseSecret, Accept: "application/json" }
      });
      if (!response.ok) return send(502, { error: "Impossible de vérifier le jeton." });
      const rows = await response.json();
      if (!Array.isArray(rows) || !rows.length) return send(401, { error: "Jeton expiré ou révoqué." });
      return send(200, { success: true, epic_account_id: rows[0].epic_account_id, verified_steam_id: rows[0].verified_steam_id || null, expires_at: rows[0].expires_at });
    } catch (error) {
      console.error("Erreur vérification jeton installateur :", error.message);
      return send(500, { error: "Erreur interne." });
    }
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
    return send(401, { error: "Connecte-toi à RLFaster avant de créer un jeton." });
  }

  const tokenHash = crypto.createHash("sha256").update(sessionToken).digest("hex");
  const databaseUrl = supabaseUrl.replace(/\/+$/, "");
  const headers = {
    apikey: supabaseSecret,
    "Content-Type": "application/json",
    Accept: "application/json"
  };

  try {
    const sessionParams = new URLSearchParams({
      select: "epic_account_id",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1"
    });

    const sessionResponse = await fetch(
      `${databaseUrl}/rest/v1/epic_sessions?${sessionParams}`,
      { headers }
    );

    if (!sessionResponse.ok) {
      console.error("Erreur vérification session :", sessionResponse.status);
      return send(502, { error: "Impossible de vérifier la session." });
    }

    const sessions = await sessionResponse.json();
    if (!Array.isArray(sessions) || sessions.length === 0) {
      return send(401, { error: "Session RLFaster expirée. Reconnecte-toi." });
    }

    const accountId = sessions[0].epic_account_id;
    const connectorToken = crypto.randomBytes(32).toString("hex");
    const connectorTokenHash = crypto
      .createHash("sha256")
      .update(connectorToken)
      .digest("hex");
    const expiresAt = new Date(
      Date.now() + TOKEN_DURATION_SECONDS * 1000
    ).toISOString();

    const saveResponse = await fetch(
      `${databaseUrl}/rest/v1/rocket_league_connector_tokens?on_conflict=epic_account_id`,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          epic_account_id: accountId,
          token_hash: connectorTokenHash,
          expires_at: expiresAt,
          created_at: new Date().toISOString(),
          last_used_at: null
        })
      }
    );

    if (!saveResponse.ok) {
      console.error("Erreur création jeton connecteur :", saveResponse.status,
        await saveResponse.text());
      return send(502, { error: "Impossible de créer le jeton du connecteur." });
    }

    return send(200, {
      success: true,
      connector_token: connectorToken,
      expires_at: expiresAt,
      message: "Copie ce jeton dans le connecteur. Il ne sera plus affiché. Sa validité est prolongée de 90 jours après chaque match enregistré."
    });
  } catch (error) {
    console.error("Erreur jeton connecteur :", error.message);
    return send(500, { error: "Erreur interne." });
  }
};
