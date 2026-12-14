// Comparateur public de joueurs professionnels via Octane.gg
module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "s-maxage=900, stale-while-revalidate=3600");
  res.setHeader("Access-Control-Allow-Origin", "https://www.rlfaster.fr");

  const send = (status, data) => res.status(status).json(data);
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(405, { success: false, error: "Méthode non autorisée." });
  }

  const clean = value => String(value || "").trim().replace(/\s+/g, " ").slice(0, 60);
  const firstName = clean(req.query?.player1);
  const secondName = clean(req.query?.player2);
  if (!firstName || !secondName || firstName.toLowerCase() === secondName.toLowerCase()) {
    return send(400, { success: false, error: "Indique deux pseudos différents." });
  }

  const base = "https://zsr.octane.gg";
  const safeJson = async url => {
    const response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "RLFaster/1.0" }
    });
    if (!response.ok) throw new Error("Octane.gg a répondu " + response.status);
    return response.json();
  };
  const normalize = value => String(value || "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

  try {
    // L'API Octane expose la liste des joueurs et leurs fiches publiques.
    const directory = await safeJson(base + "/players?perPage=100&page=1");
    const players = Array.isArray(directory) ? directory :
      (directory.players || directory.docs || directory.results || []);
    const findPlayer = query => {
      const q = normalize(query);
      const exact = players.find(p => [p.tag, p.name, p.slug].some(v => normalize(v) === q));
      if (exact) return exact;
      const matches = players.filter(p => [p.tag, p.name, p.slug].some(v => normalize(v).includes(q)));
      return matches.length === 1 ? matches[0] : null;
    };

    const selected = [findPlayer(firstName), findPlayer(secondName)];
    if (selected.some(p => !p)) {
      const suggestions = selected.map((p, i) => p ? null : {
        query: i === 0 ? firstName : secondName,
        matches: players.filter(candidate =>
          [candidate.tag, candidate.name, candidate.slug].some(v =>
            normalize(v).includes(normalize(i === 0 ? firstName : secondName))
          )
        ).slice(0, 6).map(p => p.tag || p.name)
      });
      return send(404, {
        success: false,
        error: "Un joueur n'a pas été trouvé sans ambiguïté dans la base professionnelle.",
        suggestions: suggestions.filter(Boolean)
      });
    }

    const getStats = async player => {
      const slug = player.slug || player._id || player.id;
      const result = {
        games: null, wins: null, goals: null, assists: null,
        saves: null, shots: null, score: null
      };
      if (!slug) return result;

      const fields = ["goals", "assists", "saves", "shots", "score", "games", "wins"];
      const values = await Promise.all(fields.map(async stat => {
        try {
          const data = await safeJson(
            base + "/stats/players?" +
            new URLSearchParams({ stat, player: slug }).toString()
          );
          const rows = data.stats || data.results || [];
          const list = Array.isArray(rows) ? rows : [rows];
          const row = list.find(item => {
            const id = item?.player?._id || item?.player?.id || item?.player?.slug ||
              item?.player || item?._id || item?.id;
            return !id || String(id) === String(slug) ||
              normalize(item?.player?.tag || "") === normalize(player.tag || "");
          }) || list[0];
          const candidates = [
            row?.stats?.[stat], row?.[stat], row?.value, row?.total,
            row?.count, row?.statValue, data?.[stat]
          ];
          const raw = candidates.find(value => value !== undefined && value !== null);
          const value = Number(raw);
          return [stat, raw !== undefined && Number.isFinite(value) ? value : null,
            row?.games || data.games || null];
        } catch (_) {
          return [stat, null, null];
        }
      }));

      let games = null, wins = null;
      for (const [stat, value, gameData] of values) {
        result[stat] = value;
        if (gameData) {
          if (Number.isFinite(Number(gameData.total))) games = Number(gameData.total);
          if (Number.isFinite(Number(gameData.wins))) wins = Number(gameData.wins);
        }
      }
      result.games = games;
      result.wins = wins;
      return result;
    };

    const output = await Promise.all(selected.map(async player => ({
      name: player.tag || player.name || player.slug,
      tag: player.tag || null,
      team: player.team?.name || player.team || null,
      country: player.country || player.nationality || null,
      image: player.image || player.avatar || null,
      active: player.active,
      stats: await getStats(player)
    })));

    return send(200, {
      success: true,
      players: output,
      source: "Octane.gg",
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error("Comparateur pro indisponible:", error.message);
    return send(502, {
      success: false,
      error: "La base de statistiques professionnelles est momentanément inaccessible. Réessaie plus tard."
    });
  }
};
