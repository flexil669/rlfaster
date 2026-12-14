const crypto = require("crypto");

const getRedirectUri = () => {
  if (process.env.VERCEL_ENV === "preview") {
    const previewHost =
      process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;

    // Only accept Vercel preview hosts; never derive OAuth callbacks
    // from an arbitrary request Host header.
    if (previewHost && /^[a-z0-9.-]+\.vercel\.app$/i.test(previewHost)) {
      return `https://${previewHost}/api/auth/epic`;
    }

    throw new Error("URL de prévisualisation Vercel manquante ou invalide.");
  }

  return "https://rlfaster.fr/api/auth/epic";
};

const DEPLOYMENT_ID = "91b1eb8b0ea44005ab9c3bbaf79dd677";
const SESSION_DURATION = 30 * 24 * 60 * 60;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  // Normalize environment values: Vercel variables can accidentally contain
  // leading/trailing whitespace when copied into the dashboard.
  const clientId = (process.env.EPIC_CLIENT_ID || "").trim();
  const clientSecret = (process.env.EPIC_CLIENT_SECRET || "").trim();
  const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
  const supabaseSecret = (process.env.SUPABASE_SECRET_KEY || "").trim();

  const clearStateCookie =
    "epic_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth/; Max-Age=0";

  if (!clientId || !clientSecret || !supabaseUrl || !supabaseSecret) {
    return res.status(500).send("Configuration manquante.");
  }

  let redirectUri;
  try {
    redirectUri = getRedirectUri();
  } catch (error) {
    console.error("Configuration OAuth :", error.message);
    return res.status(500).send("Configuration de connexion manquante.");
  }

  const code =
    typeof req.query.code === "string" ? req.query.code : "";

  const receivedState =
    typeof req.query.state === "string" ? req.query.state : "";

  // Epic can reject the client before returning an authorization code.
  // Keep the provider's diagnostic in server logs only; never expose it to visitors.
  if (req.query.error) {
    const providerError = typeof req.query.error === "string"
      ? req.query.error.slice(0, 120)
      : "unknown";
    const providerDescription =
      typeof req.query.error_description === "string"
        ? req.query.error_description.slice(0, 300)
        : "";
    console.error("Erreur d'autorisation Epic :", providerError, providerDescription);
    res.setHeader("Set-Cookie", clearStateCookie);
    return res.status(400).send("Epic a refusé la demande de connexion.");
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
      redirect_uri: redirectUri,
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
      redirect_uri: redirectUri,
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
      console.error(
        "Erreur échange OAuth Epic :",
        tokenResponse.status,
        typeof tokenData.error === "string" ? tokenData.error.slice(0, 120) : "Erreur inconnue",
        typeof tokenData.error_description === "string"
          ? tokenData.error_description.slice(0, 300)
          : ""
      );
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

    return res.redirect(302, "/");

  } catch (error) {
    console.error("Erreur de connexion :", error.message);

    return res.status(500).send(
      "Erreur pendant la connexion."
    );
  }
};
