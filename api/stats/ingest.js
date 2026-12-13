
const crypto = require("crypto");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Méthode non autorisée."
    });
  }

  const ingestSecret = process.env.RLFASTER_INGEST_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!ingestSecret || !supabaseUrl || !supabaseSecret) {
    return res.status(500).json({
      error: "Configuration serveur manquante."
    });
  }

  // Vérification du connecteur Windows
  const authorization = req.headers.authorization || "";
  const suppliedSecret = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  const expectedBuffer = Buffer.from(ingestSecret);
  const suppliedBuffer = Buffer.from(suppliedSecret);

  if (
    !suppliedSecret ||
    expectedBuffer.length !== suppliedBuffer.length ||
    !crypto.timingSafeEqual(expectedBuffer, suppliedBuffer)
  ) {
    return res.status(401).json({
      error: "Accès refusé."
    });
  }

  try {
    const body = typeof req.body === "string"
      ? JSON.parse(req.body)
      : req.body;

    if (!body || typeof body !== "object") {
      return res.status(400).json({
        error: "Données invalides."
      });
    }

    const {
      epic_account_id,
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
      typeof epic_account_id !== "string" ||
      !/^[a-f0-9]{32}$/i.test(epic_account_id) ||
      typeof match_guid !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(match_guid) ||
      ![0, 1].includes(team_num) ||
      typeof won !== "boolean"
    ) {
      return res.status(400).json({
        error: "Identifiants ou données du match invalides."
      });
    }

    const integerFields = {
      playlist_id,
      team_score,
      opponent_score,
      winner_team_num,
      player_score,
      goals,
      shots,
      assists,
      saves,
      touches,
      demos
    };

    for (const [key, value] of Object.entries(integerFields)) {
      if (
        value !== null &&
        value !== undefined &&
        (!Number.isInteger(value) || value < 0)
      ) {
        return res.status(400).json({
          error: "Statistique invalide : " + key
        });
      }
    }

    const baseUrl = supabaseUrl.replace(/\/+$/, "");

    const record = {
      epic_account_id,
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
      `${baseUrl}/rest/v1/rocket_league_matches?on_conflict=epic_account_id,match_guid`,
      {
        method: "POST",
        headers: {
          apikey: supabaseSecret,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify(record)
      }
    );

    if (!databaseResponse.ok) {
      console.error(
        "Erreur Supabase :",
        databaseResponse.status,
        await databaseResponse.text()
      );

      return res.status(502).json({
        error: "Impossible d'enregistrer le match."
      });
    }

    return res.status(200).json({
      success: true,
      message: "Match enregistré dans RLFaster."
    });

  } catch (error) {
    console.error("Erreur ingestion :", error.message);

    return res.status(500).json({
      error: "Erreur interne."
    });
  }
};

