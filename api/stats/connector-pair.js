const crypto = require("node:crypto");
const steam = require("../../lib/steam-link");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const send = (status, data) => res.status(status).json(data);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(405, { error: "Méthode non autorisée." });
  }
  const origins = new Set(["https://www.rlfaster.fr", "https://rlfaster.fr"]);
  if (process.env.VERCEL_ENV === "preview") {
    for (const host of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) {
      if (typeof host === "string" && /^[a-z0-9.-]+\.vercel\.app$/i.test(host)) origins.add("https://" + host);
    }
  }
  if (!origins.has(req.headers.origin) || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
    return send(403, { error: "Requête non autorisée." });
  }
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; }
  catch { return send(400, { error: "Données invalides." }); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(k => !["pairing_hash", "replace_existing", "platform"].includes(k)) ||
      typeof body.pairing_hash !== "string" || !/^[a-f0-9]{64}$/.test(body.pairing_hash) ||
      typeof body.replace_existing !== "boolean" || (body.platform !== undefined && !["steam","epic"].includes(body.platform))) {
    return send(400, { error: "Demande d’association invalide." });
  }
  const session = (req.headers.cookie || "").match(/(?:^|;\s*)rlfaster_session=([a-f0-9]{64})(?=;|$)/i);
  if (!session) return send(401, { error: "Connecte-toi à RLFaster avant d’associer le programme." });
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
  if (!url || !key) return send(500, { error: "Configuration serveur manquante." });
  const headers = { apikey: key, Accept: "application/json", "Content-Type": "application/json" };
  async function db(table, params, init = {}) {
    const response = await fetch(url + "/rest/v1/" + table + "?" + params, {
      ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) { const error = new Error("Base de données : " + response.status); error.status = response.status; throw error; }
    const text = await response.text();
    return text ? JSON.parse(text) : [];
  }
  try {
    const now = new Date();
    const sessions = await db("epic_sessions", new URLSearchParams({
      select: "epic_account_id",
      token_hash: "eq." + crypto.createHash("sha256").update(session[1]).digest("hex"),
      expires_at: "gt." + now.toISOString(), limit: "1"
    }));
    if (!Array.isArray(sessions) || !sessions.length) return send(401, { error: "Session expirée. Reconnecte-toi." });
    const accountId = sessions[0].epic_account_id;
    const steamId = body.platform === "steam" ? steam.readProof(req, body.pairing_hash, steam.session(req)) : null;
    if (body.platform === "steam" && !steamId) return send(403,{error:"Valide d’abord ton compte Steam via le bouton de connexion Steam."});
    const tokens = await db("rocket_league_connector_tokens", new URLSearchParams({
      select: "token_hash,expires_at,last_used_at,verified_steam_id", epic_account_id: "eq." + accountId, limit: "1"
    }));
    const current = tokens[0];
    const active = current && Date.parse(current.expires_at) > now.getTime();
    if (active && current.token_hash === body.pairing_hash && (current.verified_steam_id || null) === steamId) {
      // Retrying the same consent does not rotate or renew a token.
      return send(200, { success: true, expires_at: current.expires_at, last_used_at: current.last_used_at });
    }
    if (active && !body.replace_existing) {
      return send(409, { error: "Un connecteur est déjà lié à ce compte. Confirme son remplacement uniquement si tu souhaites le désactiver.", active_connector: true });
    }
    const record = {
      token_hash: body.pairing_hash,
      verified_steam_id: steamId,
      expires_at: new Date(now.getTime() + 90 * 86400000).toISOString(),
      created_at: now.toISOString(),
      last_used_at: null
    };
    let written;
    if (current) {
      // Compare and swap: concurrent changes never silently overwrite a token.
      written = await db("rocket_league_connector_tokens", new URLSearchParams({
        epic_account_id: "eq." + accountId,
        token_hash: "eq." + current.token_hash,
        ...(!body.replace_existing ? { expires_at: "lte." + now.toISOString() } : {}),
        select: "expires_at"
      }), {
        method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify(record)
      });
    } else {
      written = await db("rocket_league_connector_tokens", new URLSearchParams({
        on_conflict: "epic_account_id", select: "expires_at"
      }), {
        method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify({ ...record, epic_account_id: accountId })
      });
    }
    if (!Array.isArray(written) || !written.length) {
      return send(409, { error: "Le connecteur a changé entre-temps. Vérifie ton compte et réessaie." });
    }
    // Never return the bearer token; only the native installer has it.
    return send(200, { success: true, expires_at: record.expires_at, last_used_at: null });
  } catch (error) {
    if (error.status === 409) return send(409, {error:"Ce compte Steam est déjà associé à un autre compte RLFaster. Utilise le compte Epic correspondant ou contacte l’assistance."});
    console.error("Association connecteur :", error.message);
    return send(502, { error: "Impossible d’associer le connecteur pour le moment." });
  }
};
