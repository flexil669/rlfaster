// Comparateur de joueurs professionnels via les données ouvertes Pro Cards.
// Données RLCS issues de Liquipedia (CC BY-SA 3.0) et des replays officiels ballchasing.
const https = require("https");
const HOST = "https://rlprocards.com";

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "https://www.rlfaster.fr");
  res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=900");
  const send = (status, data) => res.status(status).json(data);
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(405, { success: false, error: "Méthode non autorisée." });
  }

  const clean = value => String(value || "").trim().replace(/\s+/g, " ").slice(0, 60);
  const names = [clean(req.query?.player1), clean(req.query?.player2)];
  const normalize = value => String(value || "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const slugify = value => String(value || "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  if (!names[0] || !names[1] || normalize(names[0]) === normalize(names[1])) {
    return send(400, { success: false, error: "Indique deux pseudos différents." });
  }

  const requestJson = (url, redirects = 0) => new Promise((resolve, reject) => {
    const request = https.get(url, {
      agent: false,
      family: 4,
      headers: { Accept: "application/json", "User-Agent": "RLFaster/1.0 (+https://www.rlfaster.fr)" }
    }, response => {
      const status = response.statusCode || 0;
      if ([301,302,303,307,308].includes(status) && response.headers.location && redirects < 3) {
        response.resume();
        const next = new URL(response.headers.location, url).toString();
        return resolve(requestJson(next, redirects + 1));
      }
      if (status < 200 || status >= 300) {
        response.resume();
        return reject(Object.assign(new Error("Source Pro Cards HTTP " + status), { code: "HTTP_" + status }));
      }
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 12 * 1024 * 1024) request.destroy(Object.assign(new Error("Réponse Pro Cards trop volumineuse"), { code: "RESPONSE_TOO_LARGE" }));
      });
      response.on("end", () => {
        try { resolve(JSON.parse(body)); }
        catch (_) { reject(Object.assign(new Error("Réponse JSON Pro Cards invalide"), { code: "INVALID_JSON" })); }
      });
      response.on("error", reject);
    });
    request.setTimeout(12000, () => request.destroy(Object.assign(new Error("Délai dépassé pour Pro Cards"), { code: "ETIMEDOUT" })));
    request.on("error", reject);
  });

  const collectIndex = root => {
    const found = [];
    const seen = new Set();
    const visit = (value, key = "") => {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        value.forEach(item => visit(item));
        return;
      }
      const slug = typeof value.slug === "string" ? value.slug :
        (typeof value.url === "string" ? value.url.split("/").filter(Boolean).pop() : "");
      const name = value.name || value.tag || value.player || value.handle || "";
      if (slug && (name || value.current_team || value.cards)) {
        found.push({ slug, name: String(name || slug), team: value.current_team || value.team || null, country: value.country || null });
      } else if (key && typeof value === "object" && (value.name || value.current_team)) {
        found.push({ slug: key, name: String(value.name || key), team: value.current_team || value.team || null, country: value.country || null });
      }
      Object.entries(value).forEach(([childKey, child]) => visit(child, childKey));
    };
    visit(root);
    const unique = new Map();
    found.forEach(item => unique.set(item.slug, item));
    return [...unique.values()];
  };

  try {
    let index = null;
    const findProfile = async query => {
      // Le slug est généralement le pseudo en minuscules séparé par des tirets.
      const directSlug = slugify(query);
      try {
        const profile = await requestJson(HOST + "/data/player/" + encodeURIComponent(directSlug) + ".json");
        if (profile && profile.slug) return profile;
      } catch (_) {}

      if (!index) {
        // Index public documenté par Pro Cards, utilisé pour résoudre les pseudos et variantes.
        index = collectIndex(await requestJson(HOST + "/players.json"));
      }
      const wanted = normalize(query);
      const exact = index.find(item => normalize(item.name) === wanted || normalize(item.slug) === wanted);
      const matches = exact ? [exact] : index.filter(item =>
        normalize(item.name).includes(wanted) || normalize(item.slug).includes(wanted)
      );
      if (matches.length !== 1) {
        const suggestions = matches.slice(0, 8).map(item => item.name);
        throw Object.assign(new Error(matches.length
          ? "Pseudo ambigu. Choisis un résultat plus précis."
          : "Joueur introuvable dans la base RLCS Pro Cards."), { code: "PLAYER_NOT_FOUND", suggestions });
      }
      return requestJson(HOST + "/data/player/" + encodeURIComponent(matches[0].slug) + ".json");
    };

    const profiles = await Promise.all(names.map(findProfile));
    const players = profiles.map(profile => {
      const seasons = Object.entries(profile.season_stats || {})
        .filter(([, stats]) => stats && Number(stats.games) > 0)
        .sort((a,b) => Number(b[0]) - Number(a[0]));
      const selected = seasons[0] || null;
      const season = selected ? selected[0] : null;
      const raw = selected ? selected[1] : {};
      const games = Number(raw.games);
      const validGames = Number.isFinite(games) && games > 0 ? games : null;
      const cards = profile.cards || {};
      const card = (season && cards[season]) || Object.values(cards).filter(item => item && !item.live).slice(-1)[0] || null;
      const total = key => {
        const value = Number(raw[key]);
        return validGames && Number.isFinite(value) ? Math.round(value * validGames * 100) / 100 : null;
      };
      const winRate = Number(raw.win_rate);
      return {
        name: profile.name || profile.slug,
        tag: profile.name || profile.slug,
        team: raw.team || profile.current_team || (card && card.team) || null,
        country: profile.country || null,
        active: Boolean(profile.cards && profile.cards[String(new Date().getFullYear())]),
        profileUrl: profile.url || (profile.slug ? HOST + "/" + profile.slug : null),
        rating: card && Number.isFinite(Number(card.rating)) ? Number(card.rating) : null,
        ratingSeason: season,
        ratingOffense: card && Number.isFinite(Number(card.off)) ? Number(card.off) : null,
        ratingDefense: card && Number.isFinite(Number(card.def)) ? Number(card.def) : null,
        stats: {
          season,
          games: validGames,
          wins: validGames && Number.isFinite(winRate) ? Math.round(validGames * winRate / 100 * 100) / 100 : null,
          winRate: Number.isFinite(winRate) ? winRate : null,
          goals: total("goals_per_game"),
          assists: total("assists_per_game"),
          saves: total("saves_per_game"),
          shots: total("shots_per_game"),
          score: total("score_per_game"),
          goalsPerGame: Number.isFinite(Number(raw.goals_per_game)) ? Number(raw.goals_per_game) : null,
          assistsPerGame: Number.isFinite(Number(raw.assists_per_game)) ? Number(raw.assists_per_game) : null,
          savesPerGame: Number.isFinite(Number(raw.saves_per_game)) ? Number(raw.saves_per_game) : null,
          shotsPerGame: Number.isFinite(Number(raw.shots_per_game)) ? Number(raw.shots_per_game) : null,
          scorePerGame: Number.isFinite(Number(raw.score_per_game)) ? Number(raw.score_per_game) : null,
          shootingPct: Number.isFinite(Number(raw.shooting_pct)) ? Number(raw.shooting_pct) : null
        }
      };
    });

    const available = players.reduce((count, player) =>
      count + Object.values(player.stats).filter(value => value !== null && Number.isFinite(value)).length, 0);
    if (!available) return send(502, { success: false, error: "Les profils existent, mais aucune statistique RLCS exploitable n'est disponible." });

    return send(200, {
      success: true,
      players,
      source: "Pro Cards (données ouvertes RLCS)",
      sourceUrl: "https://rlprocards.com/data",
      licence: "CC BY-SA 3.0",
      updatedAt: new Date().toISOString(),
      partial: players.some(player => !player.stats.games)
    });
  } catch (error) {
    console.error("Comparateur RLCS indisponible:", error.message);
    const diagnostic = error.code || error.message || "UPSTREAM_ERROR";
    const message = error.code === "PLAYER_NOT_FOUND"
      ? error.message
      : error.code === "ETIMEDOUT"
        ? "La base Pro Cards met trop de temps à répondre. Réessaie dans quelques instants."
        : "La base de statistiques professionnelles Pro Cards est momentanément inaccessible (" + String(diagnostic).slice(0, 50) + ").";
    return send(error.code === "PLAYER_NOT_FOUND" ? 404 : 502, {
      success: false,
      error: message,
      suggestions: error.suggestions || [],
      diagnostic: String(diagnostic).slice(0, 100),
      retryAfterSeconds: 30
    });
  }
};
