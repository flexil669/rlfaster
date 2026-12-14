module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }

  const has = name => Boolean((process.env[name] || "").trim());
  const previewHost =
    (process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL || "").trim();
  const previewHostValid =
    /^[a-z0-9.-]+\.vercel\.app$/i.test(previewHost);

  return res.status(200).json({
    ok: true,
    environment: process.env.VERCEL_ENV || "unknown",
    configuration: {
      epicClientIdPresent: has("EPIC_CLIENT_ID"),
      epicClientSecretPresent: has("EPIC_CLIENT_SECRET"),
      supabaseUrlPresent: has("SUPABASE_URL"),
      supabaseSecretPresent: has("SUPABASE_SECRET_KEY"),
      previewHostValid: process.env.VERCEL_ENV === "preview"
        ? previewHostValid
        : null
    }
  });
};
