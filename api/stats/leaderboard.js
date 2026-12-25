const crypto = require("node:crypto");

const METRICS = new Set(["wins", "goals", "shots", "assists", "saves", "matches", "win_rate"]);
const PERIODS = new Set(["all", "30d", "7d"]);
const PAGE_SIZE = 25;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const send = (status, data) => res.status(status).json(data);

  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return send(405, { error: "Méthode non autorisée." });
  }
  const databaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
  if (!databaseUrl || !key) return send(500, { error: "Configuration serveur manquante." });
  const headers = { apikey: key, Accept: "application/json", "Content-Type": "application/json" };

  async function db(path, options = {}) {
    const response = await fetch(databaseUrl + "/rest/v1/" + path, { ...options, headers: { ...headers, ...(options.headers || {}) }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      // Only a missing new table/RPC means the feature has not been installed.
      const error = await response.json().catch(() => ({}));
      const pending = ["42P01", "PGRST202", "PGRST205"].includes(error.code);
      if (!pending) console.error("Erreur base classement :", response.status, error.code);
      const e = new Error(pending ? "Classement en cours d’activation." : "Impossible de charger le classement.");
      e.pending = pending;
      throw e;
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async function callerAccount() {
    const match = (req.headers.cookie || "").match(/(?:^|;\s*)rlfaster_session=([a-f0-9]{64})(?=;|$)/i);
    if (!match) return null;
    const tokenHash = crypto.createHash("sha256").update(match[1]).digest("hex");
    const params = new URLSearchParams({
      select: "epic_account_id",
      token_hash: "eq." + tokenHash,
      expires_at: "gt." + new Date().toISOString(),
      limit: "1"
    });
    const data = await db("epic_sessions?" + params);
    return Array.isArray(data) && data[0] ? data[0].epic_account_id : null;
  }

  async function preference(accountId) {
    if (!accountId) return null;
    const params = new URLSearchParams({ select: "visible", epic_account_id: "eq." + accountId, limit: "1" });
    const data = await db("rlfaster_leaderboard_preferences?" + params);
    return Array.isArray(data) && data[0]?.visible === true;
  }

  if (req.method === "POST") {
    const allowedOrigins = new Set(["https://rlfaster.fr", "https://www.rlfaster.fr"]);
    if (process.env.VERCEL_ENV === "preview") {
      for (const host of [process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL]) {
        if (typeof host === "string" && /^[a-z0-9.-]+\.vercel\.app$/i.test(host)) allowedOrigins.add("https://" + host);
      }
    }
    if (!allowedOrigins.has(req.headers.origin) || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
      return send(403, { error: "Requête non autorisée." });
    }
    let body;
    try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; }
    catch { return send(400, { error: "Données invalides." }); }
    if (!body || typeof body.visible !== "boolean" || Object.keys(body).length !== 1) return send(400, { error: "Choix de participation invalide." });
    try {
      const accountId = await callerAccount();
      if (!accountId) return send(401, { error: "Connecte-toi à RLFaster." });
      await db("rlfaster_leaderboard_preferences?on_conflict=epic_account_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ epic_account_id: accountId, visible: body.visible, updated_at: new Date().toISOString() })
      });
      return send(200, { success: true, participation: body.visible });
    } catch (error) {
      return send(error.pending ? 503 : 502, { error: error.message, pending: Boolean(error.pending) });
    }
  }

  const query = req.query || {};
  const metric = query.metric ?? "wins", period = query.period ?? "all";
  const page = query.page === undefined ? 1 : Number(query.page);
  if (!METRICS.has(metric) || !PERIODS.has(period) || Array.isArray(query.page) || !Number.isInteger(page) || page < 1 || page > 4001) {
    return send(400, { error: "Filtres invalides." });
  }

  try {
    const accountId = await callerAccount();
    const [rows, participation] = await Promise.all([
      db("rpc/rlfaster_community_leaderboard", {
        method: "POST",
        body: JSON.stringify({ p_metric: metric, p_period: period, p_offset: (page - 1) * PAGE_SIZE, p_limit: PAGE_SIZE })
      }),
      preference(accountId)
    ]);
    if (!Array.isArray(rows)) throw new Error("Réponse classement invalide.");
    const entries = rows.map(row => ({
      position: row.position == null ? null : Number(row.position),
      display_name: String(row.display_name || "Joueur Epic").slice(0, 100),
      matches: Number(row.matches),
      wins: Number(row.wins),
      goals: Number(row.goals),
      shots: Number(row.shots),
      assists: Number(row.assists),
      saves: Number(row.saves),
      win_rate: row.win_rate == null ? null : Number(row.win_rate)
    }));
    return send(200, {
      success: true, metric, period, page, pageSize: PAGE_SIZE,
      total: rows.length ? Number(rows[0].total_players) : 0,
      participation, entries, updatedAt: new Date().toISOString()
    });
  } catch (error) {
    return send(error.pending ? 503 : 502, { error: error.message, pending: Boolean(error.pending) });
  }
};
