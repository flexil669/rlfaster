
const crypto = require("crypto");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const send = (status, data) =>
    res.status(status).json(data);

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(405, { error: "Méthode non autorisée." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return send(500, { error: "Configuration serveur manquante." });
  }

  // Vérifier la session Epic du visiteur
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

    // Retrouver le compte Epic associé à la session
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
      console.error("Erreur session :", sessionResponse.status);
      return send(502, { error: "Vérification de session impossible." });
    }

    const sessions = await sessionResponse.json();

    if (!sessions.length) {
      return send(401, { error: "Session expirée." });
    }

    const accountId = sessions[0].epic_account_id;

    // Récupérer uniquement les matchs de ce joueur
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
      order: "created_at.desc",
      limit: "100"
    });

    const matchResponse = await fetch(
      `${databaseUrl}/rest/v1/rocket_league_matches?${matchParams}`,
      { headers }
    );

    if (!matchResponse.ok) {
      console.error(
        "Erreur statistiques :",
        matchResponse.status,
        await matchResponse.text()
      );

      return send(502, { error: "Récupération des matchs impossible." });
    }

    const matches = await matchResponse.json();

    const wins = matches.filter(m => m.won === true).length;
    const losses = matches.filter(m => m.won === false).length;
    const total = matches.length;

    const sum = field => matches.reduce(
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
        demos: sum("demos")
      },
      matches
    });

  } catch (error) {
    console.error("Erreur statistiques :", error.message);
    return send(500, { error: "Erreur interne." });
  }
};

