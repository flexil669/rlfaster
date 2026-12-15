// RLFaster – lecture locale facultative du rang. Aucun log, pseudo ni image envoyé.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

const ROOT = 'https://www.rlfaster.fr';
const modes = new Set([10, 11, 13]);
const fingerprint = id => createHash('sha256').update(id.toLowerCase()).digest('hex');
const dir = path.dirname(fileURLToPath(import.meta.url));
const MAX_LOG = 32 * 1024 * 1024;
const MAX_AGE = 30 * 86400000;
let started = false;

function parseLocalDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [y,m,d,h,mi,s] = match.slice(1).map(Number);
  const date = new Date(y,m-1,d,h,mi,s);
  if (date.getFullYear()!==y || date.getMonth()!==m-1 || date.getDate()!==d ||
      date.getHours()!==h || date.getMinutes()!==mi || date.getSeconds()!==s) return null;
  return date.toISOString();
}

// Les lignes observées dans Launch.log associent le palier et la valeur
// de matchmaking à la recherche. Ne jamais déduire un rang des victoires.
export function createRankParser(expectedFingerprint, emit, now = Date.now) {
  let account = null, block = null;
  function feed(line) {
    if (line.length>8192) { block=null; return; }
    if (/Log file open,/i.test(line)) { account=null; block=null; }
    if (line.includes('HandleLocalPlayerLoginStatusChanged')) {
      const match = /(?:^|\s)PlayerID=([^\s]+)\s+LoginStatus=(\S+)\s+IsPrimary=(True|False)/i.exec(line);
      if (match?.[3].toLowerCase()==='true') {
        block=null;
        const id = /^Epic\|([A-Za-z0-9_-]{1,128})\|0$/i.exec(match[1]);
        account = id && match[2].toLowerCase()==='ls_loggedin' && fingerprint(id[1])===expectedFingerprint
          ? expectedFingerprint : null;
      } else if (!match) { account=null; block=null; }
      return;
    }
    if (block && ++block.lines>60) block=null;
    if (!line.includes('Matchmaking:')) return;
    if (/Matchmaking:\s*OnlineGameMatchmaking_X::RecordStart\b/.test(line)) { block=null; return; }
    const mm = /Matchmaking:\s*Pre-divide PartyLeaderMMR:\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line);
    if (mm) {
      block = account ? { mu: Number(mm[1]), tier:null, at:null, mode:null, lines:0, fingerprint:account } : null;
      return;
    }
    if (!block) return;
    const tier = /Matchmaking:\s*PartyLeaderTier=\((\d+)\)/.exec(line);
    if (tier) { block.tier=Number(tier[1]); return; }
    const search = /Matchmaking:\s*StartMatchmaking at (\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})\s+.*?\bfor playlists\s+([\d,\s]+?)\s+on\b/.exec(line);
    if (search) {
      const playlists=search[2].trim().split(/[,\s]+/).map(Number);
      block.at=parseLocalDate(search[1]);
      block.mode=playlists.length===1 && modes.has(playlists[0]) ? playlists[0]:null;
      return;
    }
    const count = /PreferredPlaylists\.Length=\((\d+)\)\s+Party\.GetOrderedPartyMemberIDs\(\)\.Length=\((\d+)\)/.exec(line);
    if (!count) return;
    const value=block; block=null;
    // Refuser une recherche à plusieurs joueurs ou plusieurs playlists :
    // le journal peut alors représenter un classement de groupe.
    const ms=Date.parse(value.at);
    const mmr=Math.round(value.mu*20+100);
    if (count[1]!=='1'||count[2]!=='1'||!modes.has(value.mode)||
        value.fingerprint!==account||!Number.isInteger(value.tier)||value.tier<0||value.tier>22||
        !Number.isInteger(mmr)||mmr<0||mmr>5000||!Number.isFinite(ms)||
        ms>now()+300000||ms<now()-MAX_AGE) return;
    emit({kind:'rank_observation',playlist_id:value.mode,rank_tier:value.tier,mmr,observed_at:value.at,account_fingerprint:value.fingerprint});
  }
  return {feed};
}

async function resolveToken(explicit) {
  const env = explicit || process.env.RLFASTER_INGEST_SECRET || process.env.RLFASTER_CONNECTOR_TOKEN;
  if (typeof env==='string' && /^[a-f0-9]{64}$/i.test(env.trim())) return env.trim();
  try {
    const config=JSON.parse(await fs.readFile(path.join(dir,'config.json'),'utf8'));
    if (typeof config.connectorToken==='string' && /^[a-f0-9]{64}$/i.test(config.connectorToken.trim())) return config.connectorToken.trim();
  } catch {}
  return null;
}
async function locateLog() {
  const homes=[path.join(os.homedir(),'Documents'), process.env.OneDrive && path.join(process.env.OneDrive,'Documents'),
    process.env.OneDriveConsumer && path.join(process.env.OneDriveConsumer,'Documents'),
    process.env.OneDriveCommercial && path.join(process.env.OneDriveCommercial,'Documents')].filter(Boolean);
  for (const root of new Set(homes)) {
    const file=path.join(root,'My Games','Rocket League','TAGame','Logs','Launch.log');
    try { if ((await fs.stat(file)).isFile()) return file; } catch {}
  }
  return null;
}

export async function startRankSync({token:provided, log=console.log}={}) {
  if (started || process.platform!=='win32') return;
  started=true;
  const say = message => log('[RLFaster rangs] '+message);
  const token=await resolveToken(provided);
  if (!token) { say('Jeton existant introuvable. Vérifie RLFASTER_INGEST_SECRET ou config.json.'); started=false; return; }
  let expected=null, file=null, fileKey='', offset=0, decoder=new StringDecoder('utf8'), rest='', parser=null;
  const pending=new Map(), sent=new Map();
  let stopped=false, busy=false, waiting=false, retryAt=0;
  const accept=data=>{
    const old=pending.get(data.playlist_id);
    if (data.observed_at > (old?.observed_at || '') && data.observed_at > (sent.get(data.playlist_id)||''))
      pending.set(data.playlist_id,data);
  };
  const makeParser=()=>createRankParser(expected,accept);
  async function connectAccount() {
    try {
      const response=await fetch(ROOT+'/api/stats/connector-token',{
        headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(10000),cache:'no-store'
      });
      if (response.status===401) { say('Jeton expiré ou révoqué. Reconnecte le connecteur sans partager ton jeton.'); stopped=true; return; }
      if (!response.ok) throw Error('HTTP '+response.status);
      const data=await response.json();
      if (!data.success||typeof data.epic_account_id!=='string') throw Error('Compte indisponible');
      expected=fingerprint(data.epic_account_id); parser=makeParser();
      say('Compte vérifié. Attente du journal Rocket League.');
    } catch { retryAt=Date.now()+30000; }
  }
  async function readLog() {
    const found=await locateLog();
    if (!found) { if(!waiting)say('En attente de Launch.log. Lance Rocket League.'); waiting=true; return; }
    waiting=false;
    const handle=await fs.open(found,'r');
    try {
      const stat=await handle.stat();
      const key=found+':'+stat.birthtimeMs+':'+stat.ino;
      if(file!==found||fileKey!==key||offset>stat.size) {
        file=found;fileKey=key;offset=0;rest='';decoder=new StringDecoder('utf8'); parser=makeParser();
      }
      if(stat.size-offset>MAX_LOG) {
        // Un journal trop volumineux ne permet plus d'identifier le compte avec certitude.
        offset=stat.size;rest='';decoder=new StringDecoder('utf8');parser=makeParser();
        say('Journal trop volumineux. Nouvelle lecture au prochain lancement du jeu.'); return;
      }
      const buf=Buffer.alloc(64*1024);
      while(offset<stat.size) {
        const {bytesRead}=await handle.read(buf,0,Math.min(buf.length,stat.size-offset),offset);
        if(!bytesRead)break;
        offset+=bytesRead;
        const lines=(rest+decoder.write(buf.subarray(0,bytesRead))).split(/\r?\n/);
        rest=lines.pop();
        if(rest.length>8192) {rest='';parser=makeParser();}
        for(const line of lines) parser.feed(line);
      }
    } finally { await handle.close(); }
  }
  async function sendPending() {
    for(const [playlist,data] of pending) {
      try {
        const response=await fetch(ROOT+'/api/stats/ingest',{
          method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
          body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(10000)
        });
        if(response.status===401) {say('Jeton expiré ou révoqué. Suivi des rangs arrêté.');stopped=true;return;}
        if(response.status===400||response.status===403) {pending.delete(playlist);say('Observation non confirmée, ignorée.');continue;}
        const result=await response.json().catch(()=>({}));
        if(!response.ok||!result.success) {retryAt=Date.now()+30000;return;}
        sent.set(playlist,data.observed_at);pending.delete(playlist);
        if(result.updated) say('Rang synchronisé : '+({10:'Solo',11:'Duos',13:'Trio'}[playlist])+' · '+data.mmr+' MMR.');
      } catch {retryAt=Date.now()+30000;return;}
    }
  }
  async function poll() {
    if(busy||stopped||Date.now()<retryAt)return;
    busy=true;
    try {
      if(!expected) await connectAccount();
      if(stopped||!expected)return;
      await readLog();
      await sendPending();
    } catch {retryAt=Date.now()+10000;}
    finally {busy=false;}
  }
  say('Suivi automatique des rangs actif. Seules les recherches classées individuelles et non ambiguës sont synchronisées.');
  void poll();
  const interval=setInterval(()=>{if(stopped)clearInterval(interval);else void poll();},5000);
  return interval;
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  void startRankSync();
}
