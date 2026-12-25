const crypto = require("node:crypto");
const s = require("../../lib/steam-link");
module.exports = async (req,res) => {
  res.setHeader("Cache-Control","private, no-store");
  res.setHeader("Referrer-Policy","no-referrer");
  if (req.method !== "GET") return res.status(405).send("Méthode non autorisée.");
  const base = s.origin(req), session = s.session(req);
  if (!base) return res.status(400).send("Adresse RLFaster invalide.");
  const redirect = (pair, result) => res.redirect(302,"/#connector-pair="+pair+"&platform=steam&steam="+result);
  const clearState = s.cookieHeader("rlfaster_steam_state","",0);
  try {
    const account = await s.getAccount(session);
    if (!account) return res.status(401).send("Connecte-toi d’abord à ton compte Epic sur RLFaster, puis relance l’association.");
    const q = req.query || {};
    if (typeof q.pair === "string" && s.HASH.test(q.pair) && !q["openid.mode"]) {
      const state = crypto.randomBytes(32).toString("hex");
      const returnTo = base+"/api/auth/steam?state="+state;
      res.setHeader("Set-Cookie",[s.cookieHeader("rlfaster_steam_state",s.sign("state",{session,pair:q.pair,state,until:Date.now()+600000})),s.cookieHeader("rlfaster_steam_proof","",0)]);
      const params = new URLSearchParams({
        "openid.ns":s.NS,"openid.mode":"checkid_setup","openid.return_to":returnTo,"openid.realm":base+"/",
        "openid.identity":s.NS+"/identifier_select","openid.claimed_id":s.NS+"/identifier_select"
      });
      return res.redirect(302,s.PROVIDER+"?"+params);
    }
    const saved = s.read("state",s.cookie(req,"rlfaster_steam_state"),session);
    if (!saved || typeof q.state!=="string" || saved.state!==q.state) return res.status(403).send("Association Steam expirée. Retourne dans l’installateur et réessaie.");
    res.setHeader("Set-Cookie",clearState);
    const steamId = s.validateAssertion(q,base+"/api/auth/steam?state="+saved.state);
    if (!steamId) return redirect(saved.pair,"failed");
    const verify = new URLSearchParams();
    for (const [k,v] of Object.entries(q)) if (k.startsWith("openid.") && typeof v==="string") verify.set(k,v);
    verify.set("openid.mode","check_authentication");
    const response = await fetch(s.PROVIDER,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:verify,redirect:"error",signal:AbortSignal.timeout(10000)});
    if (!response.ok || !/^is_valid:true\s*$/m.test(await response.text())) return redirect(saved.pair,"failed");
    res.setHeader("Set-Cookie",[clearState,s.cookieHeader("rlfaster_steam_proof",s.sign("proof",{session,pair:saved.pair,steam:steamId,until:Date.now()+600000}))]);
    return redirect(saved.pair,"verified");
  } catch (e) {
    console.error("Association Steam indisponible :",e.name);
    return res.status(502).send("Impossible de vérifier le compte Steam. Retourne sur RLFaster et réessaie.");
  }
};
