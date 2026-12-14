"use strict";

const fs = require("node:fs");
const path = require("node:path");
const WebSocket = require("ws");

const configPath = path.join(__dirname, "config.json");

function loadConfig() {
  if (!fs.existsSync(configPath)) {
    throw new Error("config.json manquant. Copie config.example.json vers config.json.");
  }

  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  for (const key of ["statsApiUrl", "ingestUrl", "connectorToken"]) {
    if (typeof config[key] !== "string" || !config[key].trim()) {
      throw new Error("Configuration invalide : " + key);
    }
  }

  if (!/^wss?:\/\//i.test(config.statsApiUrl)) {
    throw new Error("statsApiUrl doit être une adresse WebSocket locale.");
  }

  const socketUrl = new URL(config.statsApiUrl);
  if (!["127.0.0.1", "localhost", "::1"].includes(socketUrl.hostname)) {
    throw new Error("Pour la sécurité, Stats API doit rester en local.");
  }

  const ingestUrl = new URL(config.ingestUrl);
  if (ingestUrl.protocol !== "https:" && ingestUrl.hostname !== "localhost") {
    throw new Error("ingestUrl doit utiliser HTTPS.");
  }

  return {
    ...config,
    reconnectDelayMs: Number.isInteger(config.reconnectDelayMs)
      ? Math.max(1000, Math.min(config.reconnectDelayMs, 60000))
      : 5000
  };
}

const config = loadConfig();
let socket;
let latestState = null;
let currentMatch = null;
let reconnectTimer = null;
let playerListLoggedForMatch = false;
const submittedMatches = new Set();

function log(message) {
  console.log(new Date().toLocaleTimeString("fr-FR"), message);
}

function findLocalPlayer(players) {
  if (!Array.isArray(players)) return null;

  if (config.playerPrimaryId) {
    const byId = players.find(player =>
      player && player.PrimaryId === config.playerPrimaryId
    );
    if (byId) return byId;
  }

  if (config.playerName) {
    const expected = config.playerName.trim().toLocaleLowerCase();
    return players.find(player =>
      player && typeof player.Name === "string" &&
      player.Name.trim().toLocaleLowerCase() === expected
    ) || null;
  }

  return null;
}

function safeInteger(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

async function submitMatch(data, finalState, startedAt, eventMatchGuid) {
  // MatchEnded peut arriver sans identifiant exploitable dans certains cas :
  // réutilise alors l'identifiant conservé depuis MatchCreated / UpdateState.
  const candidates = [
    eventMatchGuid,
    data && data.MatchGuid,
    currentMatch && currentMatch.matchGuid,
    latestState && latestState.MatchGuid,
    finalState && finalState.MatchGuid
  ];
  const matchGuid = candidates.find(value =>
    typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value)
  );
  if (!matchGuid) {
    log("Match ignoré : aucun MatchGuid dans MatchEnded, MatchCreated ou UpdateState.");
    log("Diagnostic MatchEnded : champs reçus = " +
      Object.keys(data || {}).join(", "));
    return;
  }
  if (submittedMatches.has(matchGuid)) return;

  const state = latestState && latestState.MatchGuid === matchGuid
    ? latestState
    : (finalState && finalState.MatchGuid === matchGuid ? finalState : null);
  if (!state || !state.Game || !Array.isArray(state.Players)) {
    log("Match terminé, mais les dernières statistiques sont indisponibles.");
    return;
  }

  const player = findLocalPlayer(state.Players);
  if (!player || ![0, 1].includes(player.TeamNum)) {
    log("Joueur non identifié : vérifie playerPrimaryId ou playerName dans config.json.");
    return;
  }

  const teams = Array.isArray(state.Game.Teams) ? state.Game.Teams : [];
  const ownTeam = teams.find(team => team && team.TeamNum === player.TeamNum);
  const opponentTeam = teams.find(team => team && team.TeamNum === 1 - player.TeamNum);
  const winnerTeamNum = Number.isInteger(data.WinnerTeamNum)
    ? data.WinnerTeamNum
    : null;

  const record = {
    match_guid: matchGuid,
    playlist_id: Number.isInteger(state.Game.PlaylistId) ? state.Game.PlaylistId : null,
    arena: typeof state.Game.Arena === "string" ? state.Game.Arena : null,
    team_num: player.TeamNum,
    team_score: safeInteger(ownTeam && ownTeam.Score),
    opponent_score: safeInteger(opponentTeam && opponentTeam.Score),
    winner_team_num: winnerTeamNum,
    won: winnerTeamNum === player.TeamNum,
    player_score: safeInteger(player.Score),
    goals: safeInteger(player.Goals),
    shots: safeInteger(player.Shots),
    assists: safeInteger(player.Assists),
    saves: safeInteger(player.Saves),
    touches: safeInteger(player.Touches),
    demos: safeInteger(player.Demos),
    started_at: startedAt || null,
    ended_at: new Date().toISOString()
  };

  try {
    const response = await fetch(config.ingestUrl, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + config.connectorToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(record),
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || "Erreur serveur HTTP " + response.status);
    }

    submittedMatches.add(matchGuid);
    log("Match envoyé à RLFaster : " + matchGuid);
  } catch (error) {
    log("Envoi impossible : " + error.message);
  }
}

function handleMessage(raw) {
  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    return;
  }

  if (!message || typeof message.Event !== "string" || !message.Data) return;
  const data = message.Data;

  if (message.Event === "MatchCreated" && typeof data.MatchGuid !== "string") {
    log("MatchCreated sans MatchGuid : ce type de partie peut ne pas être synchronisable (l'API réserve cet identifiant aux matchs en ligne/LAN).");
  }

  if (message.Event === "MatchCreated" && typeof data.MatchGuid === "string") {
    currentMatch = {
      matchGuid: data.MatchGuid,
      startedAt: new Date().toISOString()
    };
    latestState = null;
    playerListLoggedForMatch = false;
    log("Match détecté : " + data.MatchGuid);
    return;
  }

  if (message.Event === "UpdateState" && typeof data.MatchGuid !== "string") {
    if (!currentMatch) {
      log("UpdateState reçu sans MatchGuid (partie locale/entraînement ou mode non pris en charge).");
    }
  }

  if (message.Event === "UpdateState" && typeof data.MatchGuid === "string") {
    latestState = data;
    if (!playerListLoggedForMatch && Array.isArray(data.Players)) {
      playerListLoggedForMatch = true;
      log("Joueurs détectés (copie l'identifiant exact dans config.json) :");
      for (const player of data.Players) {
        if (player && typeof player.Name === "string") {
          log(" - " + player.Name + " | " +
            (typeof player.PrimaryId === "string" ? player.PrimaryId : "ID indisponible"));
        }
      }
    }
    return;
  }

  if (message.Event === "MatchEnded") {
    // Capturer le contexte immédiatement : MatchDestroyed peut arriver avant
    // le traitement différé et effacer currentMatch / latestState.
    const isValidGuid = value =>
      typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
    const matchGuid = [
      data.MatchGuid,
      currentMatch && currentMatch.matchGuid,
      latestState && latestState.MatchGuid
    ].find(isValidGuid);
    const finalState = latestState;
    const startedAt = currentMatch &&
      (!matchGuid || currentMatch.matchGuid === matchGuid)
      ? currentMatch.startedAt
      : null;
    if (!matchGuid) {
      log("MatchEnded reçu sans identifiant. Champs : " +
        Object.keys(data || {}).join(", "));
    } else {
      log("Fin de match détectée : " + matchGuid);
    }
    setTimeout(() => submitMatch(data, finalState, startedAt, matchGuid), 1200);
    return;
  }

  if (message.Event === "MatchDestroyed") {
    if (currentMatch && currentMatch.matchGuid === data.MatchGuid) {
      currentMatch = null;
      latestState = null;
    }
  }
}

function connect() {
  log("Connexion à Rocket League Stats API : " + config.statsApiUrl);
  socket = new WebSocket(config.statsApiUrl, { handshakeTimeout: 5000 });

  socket.on("open", () => log("Connecté. En attente d'un match Rocket League."));
  socket.on("message", handleMessage);
  socket.on("error", error => log("Stats API : " + error.message));
  socket.on("close", () => {
    log("Stats API déconnectée. Nouvelle tentative...");
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, config.reconnectDelayMs);
    }
  });
}

process.on("SIGINT", () => {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (socket) socket.close();
  process.exit(0);
});

connect();
