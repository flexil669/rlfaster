
const crypto = require("crypto");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const send = (status, data) => res.status(status).json(data);

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(405, { error: "Méthode non autorisée." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return send(500, { error: "Configuration manquante." });
  }

  // Lire le cookie de session
  const cookies = Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map(c => c.trim().split("="))
      .filter(c => c.length >= 2)
      .map(([key, ...value]) => [key, value.join("=")])
  );

  const sessionToken = cookies.rlfaster_session;

  if (!sessionToken || !/^[a-f0-9]{64}$/i.test(sessionToken)) {
    return send(401, { authenticated: false });
  }

  // Calculer l'empreinte du jeton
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

    // Vérifier que la session existe et n'est pas expirée
    const sessionParams = new URLSearchParams({
      select: "epic_account_id,expires_at",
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
      return send(502, { error: "Erreur de vérification." });
    }

    const sessions = await sessionResponse.json();

    if (!Array.isArray(sessions) || sessions.length === 0) {
      res.setHeader(
        "Set-Cookie",
        "rlfaster_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"
      );

      return send(401, { authenticated: false });
    }

    const accountId = sessions[0].epic_account_id;

    // Récupérer le profil Epic
    const profileParams = new URLSearchParams({
      select: "epic_account_id,display_name,avatar_url,created_at",
      epic_account_id: `eq.${accountId}`,
      limit: "1"
    });

    const profileResponse = await fetch(
      `${databaseUrl}/rest/v1/profiles?${profileParams}`,
      { headers }
    );

    if (!profileResponse.ok) {
      console.error("Erreur récupération profil :", profileResponse.status);
      return send(502, { error: "Erreur de récupération du profil." });
    }

    const profiles = await profileResponse.json();

    if (!Array.isArray(profiles) || profiles.length === 0) {
      return send(404, { error: "Profil introuvable." });
    }

    const profile = profiles[0];

    return send(200, {
      authenticated: true,
      profile: {
        epicAccountId: profile.epic_account_id,
        displayName: profile.display_name,
        avatarUrl: profile.avatar_url,
        createdAt: profile.created_at
      }
    });

  } catch (error) {
    console.error("Erreur route profil :", error.message);
    return send(500, { error: "Erreur interne." });
  }
};

