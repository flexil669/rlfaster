const crypto = require("node:crypto");
const HASH = /^[a-f0-9]{64}$/;
const STEAM_ID = /^[0-9]{17}$/;
const PROVIDER = "https://steamcommunity.com/openid/login";
const NS = "http://specs.openid.net/auth/2.0";
function session(req) {
  const match = (req.headers.cookie || "").match(/(?:^|;\s*)rlfaster_session=([a-f0-9]{64})(?=;|$)/i);
  return match ? crypto.createHash("sha256").update(match[1]).digest("hex") : null;
}
function cookie(req, name) {
  return (req.headers.cookie || "").split(/;\s*/).find(s => s.startsWith(name+"="))?.slice(name.length+1) || "";
}
function mac(purpose, data) {
  const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
  if (!key) throw Error("Configuration manquante");
  return crypto.createHmac("sha256", key).update("rlfaster-steam-v1:"+purpose+":"+data).digest("hex");
}
function sign(purpose, data) {
  const encoded = Buffer.from(JSON.stringify(data)).toString("base64url");
  return encoded+"."+mac(purpose,encoded);
}
function read(purpose, token, sessionHash) {
  try {
    if (!sessionHash || !/^[A-Za-z0-9_-]{1,2048}\.[a-f0-9]{64}$/.test(token)) return null;
    const [payload, sig] = token.split(".");
    if (!crypto.timingSafeEqual(Buffer.from(sig,"hex"), Buffer.from(mac(purpose,payload),"hex"))) return null;
    const d = JSON.parse(Buffer.from(payload,"base64url"));
    if (d.session !== sessionHash || !HASH.test(d.pair) || !Number.isSafeInteger(d.until) || d.until <= Date.now()) return null;
    return d;
  } catch { return null; }
}
const cookieHeader = (name,value,age=600) => name+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+age;
function readProof(req, pair, sessionHash) {
  const data = read("proof",cookie(req,"rlfaster_steam_proof"),sessionHash);
  return data && data.pair === pair && STEAM_ID.test(data.steam) ? data.steam : null;
}
async function getAccount(sessionHash) {
  if (!sessionHash) return null;
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SECRET_KEY || "").trim();
  if (!url || !key) throw Error("Configuration manquante");
  const params = new URLSearchParams({select:"epic_account_id", token_hash:"eq."+sessionHash, expires_at:"gt."+new Date().toISOString(), limit:"1"});
  const res = await fetch(url+"/rest/v1/epic_sessions?"+params,{headers:{apikey:key,Accept:"application/json"},signal:AbortSignal.timeout(8000)});
  if (!res.ok) throw Error("Session indisponible");
  return (await res.json())[0]?.epic_account_id || null;
}
function origin(req) {
  const host = (req.headers.host || "").toLowerCase();
  return ["rlfaster.fr","www.rlfaster.fr"].includes(host) ? "https://"+host : null;
}
function validateAssertion(query, expectedReturn, now = Date.now()) {
  const get = k => typeof query[k] === "string" ? query[k] : "";
  if (get("openid.ns")!==NS || get("openid.mode")!=="id_res" || get("openid.op_endpoint")!==PROVIDER ||
      get("openid.return_to")!==expectedReturn) return null;
  const id = /^https?:\/\/steamcommunity\.com\/openid\/id\/([0-9]{17})$/.exec(get("openid.claimed_id"));
  if (!id || get("openid.identity")!==get("openid.claimed_id")) return null;
  const signed = new Set(get("openid.signed").split(","));
  if (!["op_endpoint","claimed_id","identity","return_to","response_nonce","assoc_handle"].every(k=>signed.has(k)) || !get("openid.sig") || !get("openid.assoc_handle")) return null;
  const nonce = get("openid.response_nonce");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z.{1,200}$/.test(nonce)) return null;
  const at = Date.parse(nonce.slice(0,20));
  if (!Number.isFinite(at) || at < now-600000 || at > now+60000) return null;
  return id[1];
}
module.exports={HASH,STEAM_ID,PROVIDER,NS,session,cookie,sign,read,cookieHeader,readProof,getAccount,origin,validateAssertion};
