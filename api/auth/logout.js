
const crypto = require("crypto");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const clearCookie =
    "rlfaster_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Méthode non autorisée."
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return res.status(500).json({
      error: "Configuration manquante."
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
    res.setHeader("Set-Cookie", clearCookie);
    return res.status(200).json({
      success: true,
      message: "Déjà déconnecté."
    });
  }

  try {
    const tokenHash = crypto
      .createHash("sha256")
      .update(sessionToken)
      .digest("hex");

    const databaseUrl = supabaseUrl.replace(/\/+$/, "");

    const params = new URLSearchParams({
      token_hash: `eq.${tokenHash}`
    });

    const response = await fetch(
      `${databaseUrl}/rest/v1/epic_sessions?${params}`,
      {
        method: "DELETE",
        headers: {
          apikey: supabaseSecret
        }
      }
    );

    if (!response.ok) {
      console.error(
        "Erreur suppression session Supabase :",
        response.status
      );

      return res.status(502).json({
        error: "Impossible de supprimer la session."
      });
    }

    res.setHeader("Set-Cookie", clearCookie);

    return res.status(200).json({
      success: true,
      message: "Déconnexion réussie."
    });

  } catch (error) {
    console.error("Erreur déconnexion :", error.message);

    return res.status(500).json({
      error: "Erreur pendant la déconnexion."
    });
  }
};

