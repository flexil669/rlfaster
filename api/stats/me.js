
const crypto = require("crypto");

const consoleRankNames = new Set(["Non classé", ...["Bronze","Silver","Gold","Platinum","Diamond","Champion","Grand Champion"].flatMap(t => ["I","II","III"].map(n => t + " " + n)), "Supersonic Legend"]);
const consoleRequired = ["matches","wins","goals","shots","assists","saves"];
const consoleOptional = ["mvp","demos"];
const consoleModes = ["1v1","2v2","3v3"];
const consoleSelect = ["platform","season",...consoleRequired,...consoleOptional,...consoleModes.flatMap(mode=>["rank_"+mode,"mmr_"+mode]),"captured_at"].join(",");
function parseConsoleSeason(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.confirmed !== true) return null;
  const allowed = new Set(["confirmed","platform","season",...consoleRequired,...consoleOptional,...consoleModes.flatMap(mode=>["rank_"+mode,"mmr_"+mode])]);
  if (Object.keys(body).some(k=>!allowed.has(k))) return null;
  if (!["playstation","xbox","switch"].includes(body.platform)) return null;
  const number = (v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
  if (!number(body.season,1,999)) return null;
  const result = { platform: body.platform, season: body.season };
  for (const k of consoleRequired) {
    if (!number(body[k],0,["matches","wins"].includes(k)?10000000:100000000)) return null;
    result[k]=body[k];
  }
  if (result.wins>result.matches) return null;
  for (const k of consoleOptional) {
    const v=body[k]??null;
    if(v!==null&&!number(v,0,k==="mvp"?result.matches:100000000)) return null;
    result[k]=v;
  }
  for(const mode of consoleModes){
    const rank=body["rank_"+mode]??null,mmr=body["mmr_"+mode]??null;
    if(rank!==null&&!consoleRankNames.has(rank))return null;
    if(mmr!==null&&!number(mmr,0,10000))return null;
    result["rank_"+mode]=rank;
    result["mmr_"+mode]=mmr;
  }
  return result;
}


module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const send = (status, data) =>
    res.status(status).json(data);

  if (!["GET","POST","DELETE"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, DELETE");
    return send(405, { error: "Méthode non autorisée." });
  }
  let consoleInput = null;
  if (req.method !== "GET") {
    const origins = new Set(["https://www.rlfaster.fr","https://rlfaster.fr"]);
    if (process.env.VERCEL_ENV === "preview") {
      for (const host of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) {
        if (typeof host === "string" && /^[a-z0-9.-]+\.vercel\.app$/i.test(host)) origins.add("https://"+host);
      }
    }
    if (!origins.has(req.headers.origin)) return send(403,{error:"Requête non autorisée."});
    if (req.method==="POST") {
      if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))return send(415,{error:"Format JSON requis."});
      try{consoleInput=parseConsoleSeason(typeof req.body==="string"?JSON.parse(req.body):req.body);}catch{}
      if(!consoleInput)return send(400,{error:"Vérifie les statistiques, les rangs et la confirmation. Les victoires et MVP ne doivent pas dépasser les matchs."});
    }
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecret = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecret) {
    return send(500, {
      error: "Configuration serveur manquante."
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
    return send(401, { error: "Connexion Epic requise." });
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(sessionToken)
    .digest("hex");

  try {
    const databaseUrl = supabaseUrl.replace(/\/+$/, "");

    const headers = {
      apikey: supabaseSecret,
      Accept: "application/json"
    };

    // Fonction sécurisée de lecture Supabase
    async function getRows(table, params) {
      const response = await fetch(
        `${databaseUrl}/rest/v1/${table}?${params}`,
        { headers }
      );

      const text = await response.text();

      if (!response.ok) {
        console.error(
          `Erreur ${table}:`,
          response.status,
          text
        );

        throw new Error(`Lecture impossible : ${table}`);
      }

      return text ? JSON.parse(text) : [];
    }

    // Retrouver la session Epic
    const sessionParams = new URLSearchParams({
      select: "epic_account_id",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1"
    });

    const sessions = await getRows(
      "epic_sessions",
      sessionParams
    );

    if (!sessions.length) {
      return send(401, { error: "Session expirée." });
    }

    const accountId = sessions[0].epic_account_id;

    const consoleParams = new URLSearchParams({select:consoleSelect,epic_account_id:"eq."+accountId,limit:"1"});
    if (req.method === "POST") {
      const row = {...consoleInput,epic_account_id:accountId,captured_at:new Date().toISOString()};
      const response=await fetch(databaseUrl+"/rest/v1/rlfaster_console_season?on_conflict=epic_account_id",{
        method:"POST",headers:{...headers,"Content-Type":"application/json",Prefer:"resolution=merge-duplicates,return=minimal"},
        body:JSON.stringify(row),signal:AbortSignal.timeout(8000)
      });
      if(!response.ok){console.error("Erreur relevé console : ",response.status);return send(502,{error:"Impossible d’enregistrer le relevé console. Réessaie."});}
      const {epic_account_id,...snapshot}=row;
      return send(200,{success:true,consoleSeason:snapshot});
    }
    if(req.method==="DELETE"){
      const params=new URLSearchParams({epic_account_id:"eq."+accountId});
      const response=await fetch(databaseUrl+"/rest/v1/rlfaster_console_season?"+params,{
        method:"DELETE",headers,signal:AbortSignal.timeout(8000)
      });
      if(!response.ok)return send(502,{error:"Impossible de supprimer le relevé console. Réessaie."});
      return send(200,{success:true,consoleSeason:null});
    }


    // Historique des matchs : les statistiques globales ne doivent pas être
    // limitées aux 100 dernières parties affichées dans l'interface.
    const matchParams = new URLSearchParams({
      select: [
        "match_guid",
        "playlist_id",
        "arena",
        "team_score",
        "opponent_score",
        "won",
        "goals",
        "shots",
        "assists",
        "saves",
        "touches",
        "demos",
        "ended_at"
      ].join(","),
      epic_account_id: `eq.${accountId}`,
      order: "created_at.desc"
    });

    // Parcourir l'historique par lots pour contourner la limite REST
    // habituelle de 1 000 lignes. Le plafond protège la durée de la fonction.
    async function getPagedRows(table, params, pageSize = 1000, maxRows = 10000) {
      const rows = [];

      for (let offset = 0; offset < maxRows; offset += pageSize) {
        const response = await fetch(
          `${databaseUrl}/rest/v1/${table}?${params}`,
          {
            headers: {
              ...headers,
              "Range-Unit": "items",
              Range: `${offset}-${offset + pageSize - 1}`
            }
          }
        );

        const body = await response.text();

        if (!response.ok) {
          console.error(`Erreur ${table}:`, response.status, body);
          throw new Error(`Lecture impossible : ${table}`);
        }

        const page = body ? JSON.parse(body) : [];
        rows.push(...page);

        if (page.length < pageSize) {
          return { rows, complete: true };
        }
      }

      return { rows, complete: false };
    }

    // Carrière complète
    const careerParams = new URLSearchParams({
      select: "*",
      epic_account_id: `eq.${accountId}`,
      limit: "1"
    });

    // MMR et classements
    const rankParams = new URLSearchParams({
      select: [
        "season_name",
        "playlist_code",
        "playlist_label",
        "rank_name",
        "division",
        "mmr",
        "games_played",
        "win_streak",
        "snapshot_date"
      ].join(","),
      epic_account_id: `eq.${accountId}`,
      order: "snapshot_date.desc.nullslast,id.desc"
    });

    // Ne jamais renvoyer le jeton ni son empreinte. La lecture de son
    // état est facultative et ne doit pas bloquer les autres statistiques.
    const connectorParams = new URLSearchParams({
      select: "expires_at,last_used_at",
      epic_account_id: `eq.${accountId}`,
      limit: "1"
    });
    const liveRankParams = new URLSearchParams({
      select: "playlist_code,rank_tier,rank_name,mmr,observed_at,player_confirmed_unranked_at",
      epic_account_id: `eq.${accountId}`,
      order: "observed_at.desc"
    });
    const [matchResult, careerRows, archivedRanks, connectorRows, liveRanks, consoleRows] = await Promise.all([
      getPagedRows("rocket_league_matches", matchParams),
      getRows("rocket_league_profile_snapshots", careerParams),
      getRows("rocket_league_rank_snapshots", rankParams),
      getRows("rocket_league_connector_tokens", connectorParams).catch(() => null),
      getRows("rlfaster_live_ranks", liveRankParams).catch(() => null),
      getRows("rlfaster_console_season", consoleParams).catch(() => null)
    ]);
    const liveModes = new Set((liveRanks || []).map(rank => rank.playlist_code));
    const knownMode = rank => {
      const code = String(rank.playlist_code || "").toLowerCase();
      return ({10:"1v1",11:"2v2",13:"3v3",1:"1v1",2:"2v2",3:"3v3"})[code] || code;
    };
    const modeNames = {"1v1":"Solo","2v2":"Duos","3v3":"Trio"};
    const ranks = (liveRanks || []).map(rank => ({
      ...rank, playlist_label: modeNames[rank.playlist_code],
      rank_tier: rank.player_confirmed_unranked_at ? 0 : rank.rank_tier,
      rank_name: rank.player_confirmed_unranked_at ? "Non classé" : rank.rank_name,
      rank_confirmation: rank.player_confirmed_unranked_at ? "player" : "game_log",
      division: null, snapshot_date: rank.observed_at,
      season_name: null, rank_source: "game_log"
    })).concat(archivedRanks.filter(rank => !liveModes.has(knownMode(rank))).map(rank => ({
      ...rank, rank_source: "archive"
    })));
    const connectorRow = connectorRows && connectorRows[0];
    const connector = connectorRows === null ? { status: "unavailable" } :
      connectorRow ? {
        status: Date.parse(connectorRow.expires_at) > Date.now() ? "active" : "expired",
        expires_at: connectorRow.expires_at,
        last_used_at: connectorRow.last_used_at
      } : { status: "not_configured" };

    const allMatches = matchResult.rows;
    const matches = allMatches.slice(0, 100);
    const career = careerRows[0] || null;

    // Statistiques calculées sur tout l'historique récupéré.
    const wins = allMatches.filter(m => m.won === true).length;
    const losses = allMatches.filter(m => m.won === false).length;
    const total = allMatches.length;

    const sum = field => allMatches.reduce(
      (value, match) => value + Number(match[field] || 0),
      0
    );

    return send(200, {
      success: true,

      stats: {
        matches: total,
        wins,
        losses,
        winRate: total
          ? Math.round((wins / total) * 100)
          : 0,
        goals: sum("goals"),
        shots: sum("shots"),
        assists: sum("assists"),
        saves: sum("saves"),
        touches: sum("touches"),
        demos: sum("demos"),
        historyComplete: matchResult.complete
      },

      career,
      ranks,
      rankSyncAvailable: liveRanks !== null,
      matches,
      connector,
      consoleSeason: consoleRows?.[0] || null,
      consoleSeasonAvailable: consoleRows !== null
    });

  } catch (error) {
    console.error("Erreur statistiques :", error.message);

    return send(500, {
      error: "Impossible de récupérer les statistiques."
    });
  }
};
