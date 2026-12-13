
const crypto = require("crypto");

const REDIRECT_URI = "https://rlfaster.fr/api/auth/epic";
const DEPLOYMENT_ID = "91b1eb8b0ea44005ab9c3bbaf79dd677";

module.exports = async (req, res) => {
  const clientId = process.env.EPIC_CLIENT_ID;
  const clientSecret = process.env.EPIC_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(500).send("Configuration Epic manquante.");
  }

  if (!req.query.code) {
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

  const cookies = Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map(c => c.trim().split("="))
      .filter(c => c.length >= 2)
      .map(([k, ...v]) => [k, v.join("=")])
  );

  const stateCookie = cookies.epic_state;
  const stateReceived = req.query.state;

  if (!stateCookie || !stateReceived || stateCookie !== stateReceived) {
    return res.status(403).send(
      "Connexion refusée : vérification de sécurité échouée."
    );
  }

  res.setHeader(
    "Set-Cookie",
    "epic_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth/; Max-Age=0"
  );

  if (req.query.error) {
    return res.status(400).send("La connexion Epic a été annulée.");
  }

  try {
    const credentials = Buffer
      .from(`${clientId}:${clientSecret}`)
      .toString("base64");

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: req.query.code,
      redirect_uri: REDIRECT_URI,
      deployment_id: DEPLOYMENT_ID,
      scope: "basic_profile"
    });

    const response = await fetch(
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

    const data = await response.json();

    if (!response.ok) {
      console.error("Erreur Epic :", data);
      return res.status(502).send(
        "Epic n'a pas validé la connexion. Consultez les journaux."
      );
    }

    return res.status(200).send(
      `Connexion Epic réussie ! Bienvenue ${data.displayName || "sur RLFaster"}.`
    );

  } catch (error) {
    console.error("Erreur de connexion :", error);
    return res.status(500).send("Erreur pendant la connexion Epic.");
  }
};
