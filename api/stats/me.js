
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

    // Statistiques des matchs enregistrés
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
      order: "mmr.desc"
    });

    // Charger les trois sources
    const [matches, careerRows, ranks] = await Promise.all([
      getRows("rocket_league_matches", matchParams),
      getRows("rocket_league_profile_snapshots", careerParams),
      getRows("rocket_league_rank_snapshots", rankParams)
    ]);

    const career = careerRows[0] || null;

    // Statistiques calculées depuis les matchs RLFaster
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

      career,
      ranks,
      matches
    });

  } catch (error) {
    console.error("Erreur statistiques :", error.message);

    return send(500, {
      error: "Impossible de récupérer les statistiques."
    });
  }
};
