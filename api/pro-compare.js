// Comparateur public de joueurs professionnels via l'API publique Octane.gg
module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "https://www.rlfaster.fr");

  const send = (status, data) => res.status(status).json(data);
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(405, { success: false, error: "Méthode non autorisée." });
  }

  const clean = value => String(value || "").trim().replace(/\s+/g, " ").slice(0, 60);
  const names = [clean(req.query?.player1), clean(req.query?.player2)];
  if (!names[0] || !names[1] || names[0].toLowerCase() === names[1].toLowerCase()) {
    return send(400, { success: false, error: "Indique deux pseudos différents." });
  }

  const https = require("https");
  const base = "https://zsr.octane.gg";
  // Connexion IPv4 indépendante par requête : évite les sockets/pools partagés du runtime serverless.
  const upstreamAgent = false;
  const normalize = value => String(value || "").normalize("NFD")
    .replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

  // File d'attente et client HTTPS natif : évite le pool Undici de fetch
  // qui provoquait EBUSY sur certaines exécutions serverless.
  let activeRequests = 0;
  const requestQueue = [];
  const acquireRequestSlot = async () => {
    if (activeRequests < 2) { activeRequests++; return; }
    await new Promise(resolve => requestQueue.push(resolve));
    activeRequests++;
  };
  const releaseRequestSlot = () => {
    activeRequests--;
    const next = requestQueue.shift();
    if (next) next();
  };
  const requestJson = url => new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: "GET",
      agent: upstreamAgent,
      family: 4,
      headers: {
        Accept: "application/json",
        "User-Agent": "RLFaster/1.0 (+https://www.rlfaster.fr)",
        Connection: "close"
      }
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 2 * 1024 * 1024) {
          request.destroy(Object.assign(new Error("Réponse Octane.gg trop volumineuse"), { code: "RESPONSE_TOO_LARGE" }));
        }
      });
      response.on("end", () => {
        const status = response.statusCode || 0;
        if (status < 200 || status >= 300) {
          return reject(Object.assign(new Error("Octane.gg HTTP " + status), { code: "HTTP_" + status }));
        }
        try { resolve(JSON.parse(body)); }
        catch (_) { reject(Object.assign(new Error("Réponse JSON Octane.gg invalide"), { code: "INVALID_JSON" })); }
      });
      response.on("error", reject);
    });
    request.setTimeout(10000, () => request.destroy(Object.assign(new Error("Délai Octane.gg dépassé"), { code: "ETIMEDOUT" })));
    request.on("error", reject);
    request.end();
  });
  const safeJson = async (path, params = {}) => {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      await acquireRequestSlot();
      try {
        return await requestJson(url);
      } catch (error) {
        lastError = error;
        if (error.code && String(error.code).startsWith("HTTP_")) throw error;
        const code = error.code || (error.cause && error.cause.code);
        const transient = ["EBUSY", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ETIMEDOUT", "ENOTFOUND", "EHOSTUNREACH", "EPIPE"].includes(code);
        if (!transient || attempt === 2) break;
      } finally {
        releaseRequestSlot();
      }
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
    }
    throw lastError;
  };
  const rowsFrom = (data, key) => {
    const rows = data && (data[key] || data.results || data.docs);
    return Array.isArray(rows) ? rows : [];
  };

  try {
    // Le paramètre tag est prévu par l'API Octane et évite de limiter la recherche
    // aux seuls joueurs présents sur la première page de l'annuaire.
    const findPlayer = async query => {
      const data = await safeJson("/players", { tag: query, perPage: 100, page: 1 });
      const candidates = rowsFrom(data, "players").map(item => item && item.player ? item.player : item).filter(Boolean);
      const wanted = normalize(query);
      const exact = candidates.find(player =>
        [player.tag, player.name, player.slug].some(value => normalize(value) === wanted)
      );
      if (exact) return { player: exact, candidates };
      const partial = candidates.filter(player =>
        [player.tag, player.name, player.slug].some(value => normalize(value).includes(wanted))
      );
      return { player: partial.length === 1 ? partial[0] : null, candidates };
    };

    const found = await Promise.all(names.map(findPlayer));
    const selected = found.map(item => item.player);
    if (selected.some(player => !player)) {
      const suggestions = found.map((item, index) => item.player ? null : ({
        query: names[index],
        matches: item.candidates
          .filter(player => [player.tag, player.name, player.slug].some(value =>
            normalize(value).includes(normalize(names[index]))
          ))
          .slice(0, 8)
          .map(player => player.tag || player.name || player.slug)
      })).filter(Boolean);
      return send(404, {
        success: false,
        error: "Joueur introuvable ou pseudo ambigu dans la base professionnelle.",
        suggestions
      });
    }

    const readStatValue = (row, stat) => {
      if (!row || typeof row !== "object") return null;
      const candidates = [
        row[stat], row.stats?.[stat], row.value, row.statValue,
        row.total, row.count, row.amount,
        row.stats?.value, row.stats?.total
      ];
      for (const candidate of candidates) {
        const value = Number(candidate);
        if (candidate !== null && candidate !== undefined && Number.isFinite(value)) return value;
      }
      return null;
    };

    const getStats = async player => {
      // Octane utilise l'identifiant interne du joueur pour filtrer les agrégats.
      const playerId = player._id || player.id || player.slug;
      const stats = { games: null, wins: null, goals: null, assists: null, saves: null, shots: null, score: null };
      if (!playerId) return stats;

      const statNames = ["goals", "assists", "saves", "shots", "score"];
      await Promise.all(statNames.map(async stat => {
        try {
          const data = await safeJson("/stats/players", { stat, player: playerId, perPage: 100, page: 1 });
          const entries = rowsFrom(data, "stats");
          const matching = entries.filter(entry => {
            const refs = [
              ...(Array.isArray(entry.players) ? entry.players : []),
              ...(entry.player ? [entry.player] : [])
            ];
            return refs.some(ref => {
              const id = typeof ref === "object" ? (ref._id || ref.id || ref.slug) : ref;
              const tag = typeof ref === "object" ? ref.tag : entry.tag;
              return (id && String(id) === String(playerId)) ||
                (tag && normalize(tag) === normalize(player.tag || player.name));
            });
          });
          // L'API peut renvoyer une ligne par événement : agréger uniquement
          // les lignes qui identifient explicitement ce joueur.
          if (matching.length) {
            const values = matching.map(row => readStatValue(row, stat))
              .filter(value => value !== null && Number.isFinite(value));
            if (values.length) stats[stat] = values.reduce((sum, value) => sum + value, 0);

            const gameRows = matching.map(row => row.games)
              .filter(games => games && typeof games === "object");
            const totals = gameRows.map(games => Number(games.total))
              .filter(Number.isFinite);
            const wins = gameRows.map(games => Number(games.wins))
              .filter(Number.isFinite);
            if (totals.length) stats.games = totals.reduce((sum, value) => sum + value, 0);
            if (wins.length) stats.wins = wins.reduce((sum, value) => sum + value, 0);
          }
        } catch (_) {
          // Une statistique indisponible ne doit pas masquer les autres.
        }
      }));
      return stats;
    };

    const output = await Promise.all(selected.map(async player => ({
      name: player.tag || player.name || player.slug,
      tag: player.tag || null,
      team: typeof player.team === "object" ? player.team.name : (player.team || null),
      country: player.country || player.nationality || null,
      image: player.image || player.avatar || null,
      active: typeof player.active === "boolean" ? player.active : null,
      stats: await getStats(player)
    })));

    const available = output.reduce((count, player) =>
      count + Object.values(player.stats).filter(value => Number.isFinite(value)).length, 0);
    if (!available) {
      return send(502, {
        success: false,
        error: "Octane.gg a répondu, mais aucune statistique exploitable n'a été renvoyée. Réessaie plus tard."
      });
    }

    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=900");
    return send(200, {
      success: true,
      players: output,
      source: "Octane.gg",
      updatedAt: new Date().toISOString(),
      partial: output.some(player => Object.values(player.stats).every(value => value === null))
    });
  } catch (error) {
    console.error("Comparateur pro indisponible:", error.message);
    const causeCode = (error && error.cause && error.cause.code) || (error && error.code);
    const isNetworkFailure = error && error.message === "fetch failed";
    const diagnostic = causeCode ? " (" + String(causeCode).slice(0, 40) + ")" : "";
    res.setHeader("Retry-After", "30");
    return send(502, {
      success: false,
      error: error.name === "TimeoutError" || error.name === "AbortError"
        ? "Octane.gg ne répond pas après deux tentatives. Réessaie dans 30 secondes."
        : isNetworkFailure
          ? "Connexion au serveur Octane.gg impossible" + diagnostic + ". Le service distant ou sa résolution réseau est indisponible."
          : "Octane.gg est indisponible (" + String(error.message || "erreur réseau").slice(0, 100) + "). Réessaie plus tard.",
      diagnostic: causeCode || (error && error.message ? String(error.message).slice(0, 100) : "UPSTREAM_ERROR"),
      retryAfterSeconds: 30
    });
  }
};
