
const crypto = require("crypto");

const REDIRECT_URI = "https://rlfaster.fr/api/auth/epic";
const DEPLOYMENT_ID = "91b1eb8b0ea44005ab9c3bbaf79dd677";
const SESSION_DURATION = 30 * 24 * 60 * 60;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const clientId = process.env.EPIC_CLIENT_ID;
  const clientSecret = process.env.EPIC_CLIENT_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  const clearStateCookie =
    "epic_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth/; Max-Age=0";

  if (!clientId || !clientSecret || !supabaseUrl || !supabaseSecret) {
    return res.status(500).send("Configuration manquante.");
  }

  const code =
    typeof req.query.code === "string" ? req.query.code : "";

  const receivedState =
    typeof req.query.state === "string" ? req.query.state : "";

  // Annulation de la connexion Epic
  if (req.query.error) {
    res.setHeader("Set-Cookie", clearStateCookie);
    return res.status(400).send("Connexion Epic annulée.");
  }

  // Première étape : redirection vers Epic
  if (!code) {
    const state = crypto.randomBytes(32).toString("hex");

    res.setHeader(
      "Set-Cookie",
      `epic_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/auth/; Max-Age=600`
    );

    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      scope: "basic_profile",
      redirect_uri: REDIRECT_URI,
      state
    });

    return res.redirect(
      `https://www.epicgames.com/id/authorize?${params.toString()}`
    );
  }

  // Vérification de sécurité
  const cookies = Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map(c => c.trim().split("="))
      .filter(c => c.length >= 2)
      .map(([k, ...v]) => [k, v.join("=")])
  );

  if (
    !cookies.epic_state ||
    !receivedState ||
    cookies.epic_state !== receivedState
  ) {
    res.setHeader("Set-Cookie", clearStateCookie);
    return res.status(403).send("Vérification de sécurité échouée.");
  }

  res.setHeader("Set-Cookie", clearStateCookie);

  try {
    // Échange du code contre le jeton Epic
    const credentials = Buffer
      .from(`${clientId}:${clientSecret}`)
      .toString("base64");

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      deployment_id: DEPLOYMENT_ID,
      scope: "basic_profile"
    });

    const tokenResponse = await fetch(
      "https://api.epicgames.dev/epic/oauth/v2/token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body
      }
    );

    const tokenData = await tokenResponse.json().catch(() => ({}));

    if (!tokenResponse.ok) {
      console.error("Erreur Epic :", tokenResponse.status,
        tokenData.error || "Erreur inconnue");
      return res.status(502).send("Epic a refusé la connexion.");
    }

    const accessToken = tokenData.access_token;
    const accountId = tokenData.account_id;

    if (!accessToken || !accountId) {
      return res.status(502).send("Compte Epic introuvable.");
    }

    // Récupération du nom du joueur
    let displayName = tokenData.displayName || "Joueur Epic";

    const accountResponse = await fetch(
      `https://api.epicgames.dev/epic/id/v2/accounts?accountId=${encodeURIComponent(accountId)}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      }
    );

    if (accountResponse.ok) {
      const accountData = await accountResponse.json();
      const account = Array.isArray(accountData)
        ? accountData[0]
        : accountData;

      if (account && account.displayName) {
        displayName = account.displayName;
      }
    } else {
      console.error(
        "Impossible de récupérer le nom Epic :",
        accountResponse.status
      );
    }

    // Connexion à Supabase
    const databaseUrl = supabaseUrl.replace(/\/+$/, "");

    const databaseHeaders = {
      apikey: supabaseSecret,
      "Content-Type": "application/json"
    };

    // Enregistrement du profil
    const profileResponse = await fetch(
      `${databaseUrl}/rest/v1/profiles?on_conflict=epic_account_id`,
      {
        method: "POST",
        headers: {
          ...databaseHeaders,
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          epic_account_id: accountId,
          display_name: displayName,
          updated_at: new Date().toISOString()
        })
      }
    );

    if (!profileResponse.ok) {
      console.error(
        "Erreur profil Supabase :",
        profileResponse.status,
        await profileResponse.text()
      );

      return res.status(502).send(
        "Impossible d'enregistrer le profil."
      );
    }

    // Création d'un identifiant de session aléatoire
    const sessionToken = crypto.randomBytes(32).toString("hex");

    // On enregistre uniquement son empreinte dans Supabase
    const tokenHash = crypto
      .createHash("sha256")
      .update(sessionToken)
      .digest("hex");

    const expiresAt = new Date(
      Date.now() + SESSION_DURATION * 1000
    ).toISOString();

    const sessionResponse = await fetch(
      `${databaseUrl}/rest/v1/epic_sessions`,
      {
        method: "POST",
        headers: {
          ...databaseHeaders,
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          epic_account_id: accountId,
          token_hash: tokenHash,
          expires_at: expiresAt
        })
      }
    );

    if (!sessionResponse.ok) {
      console.error(
        "Erreur session Supabase :",
        sessionResponse.status,
        await sessionResponse.text()
      );

      return res.status(502).send(
        "Impossible de créer la session."
      );
    }

    // Création du cookie de session sécurisé
    res.setHeader("Set-Cookie", [
      clearStateCookie,
      `rlfaster_session=${sessionToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_DURATION}`
    ]);

    return res.status(200).send(
      `Connexion Epic réussie ! Bienvenue ${displayName} sur RLFaster ! Profil enregistré.`
    );

  } catch (error) {
    console.error("Erreur de connexion :", error.message);

    return res.status(500).send(
      "Erreur pendant la connexion."
    );
  }
};
