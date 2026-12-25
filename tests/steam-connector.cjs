const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {test} = require("node:test");
const steam = require("../lib/steam-link");
const auth = require("../api/auth/steam");
const pair = require("../api/stats/connector-pair");
const ingest = require("../api/stats/ingest");
process.env.SUPABASE_URL = "https://db.example.invalid";
process.env.SUPABASE_SECRET_KEY = "test-key-not-real";
const hash = "b".repeat(64), raw = "a".repeat(64), cookie = "rlfaster_session="+raw;
const sessionHash = crypto.createHash("sha256").update(raw).digest("hex");
const id = "76561198000000001";
function res() { return {headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},send(v){this.body=v;return this},json(v){this.body=v;return this},redirect(n,url){this.code=n;this.url=url;return this}}; }
function assertion(returnTo) {
  return {"openid.ns":steam.NS,"openid.mode":"id_res","openid.op_endpoint":steam.PROVIDER,
    "openid.return_to":returnTo,"openid.claimed_id":"https://steamcommunity.com/openid/id/"+id,"openid.identity":"https://steamcommunity.com/openid/id/"+id,
    "openid.response_nonce":new Date().toISOString().replace(/\.\d{3}Z$/,"Z")+"nonce","openid.signed":"signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
    "openid.assoc_handle":"test-handle","openid.sig":"test-signature"};
}
function proof(pairHash=hash, session=sessionHash, until=Date.now()+60000) {
  return "rlfaster_steam_proof="+steam.sign("proof",{session,pair:pairHash,until,steam:id});
}
test("Steam assertion requires exact provider, signed identity, nonce and return URL",()=>{
  const ret="https://rlfaster.fr/api/auth/steam?state=test", q=assertion(ret);
  assert.equal(steam.validateAssertion(q,ret),id);
  for(const [key,val] of [["openid.op_endpoint","https://evil.invalid"],["openid.claimed_id","https://evil.invalid/openid/id/"+id],["openid.identity","https://steamcommunity.com/openid/id/76561198000000002"],["openid.return_to","https://other.invalid"],["openid.signed","claimed_id"],["openid.response_nonce","2020-01-01T00:00:00Zold"]]) {
    assert.equal(steam.validateAssertion({...q,[key]:val},ret),null);
  }
});
test("proof is bound to the pairing, current browser session and expiry",()=>{
  const req={headers:{cookie:cookie+"; "+proof()}};
  assert.equal(steam.readProof(req,hash,sessionHash),id);
  assert.equal(steam.readProof(req,"c".repeat(64),sessionHash),null);
  assert.equal(steam.readProof(req,hash,"c".repeat(64)),null);
  assert.equal(steam.readProof({headers:{cookie:proof(hash,sessionHash,Date.now()-1)}},hash,sessionHash),null);
  assert.equal(steam.readProof({headers:{cookie:proof()+"x"}},hash,sessionHash),null);
});
test("OpenID start and callback verify with Steam, not merely browser parameters",async()=>{
  let checked=0, valid=true;
  global.fetch=async (url,opt)=>{
    if(String(url).includes("/epic_sessions?")) return Response.json([{epic_account_id:"account-A"}]);
    assert.equal(url,steam.PROVIDER); assert.equal(opt.method,"POST"); assert.equal(opt.body.get("openid.mode"),"check_authentication"); checked++;
    return new Response("ns:"+steam.NS+"\nis_valid:"+(valid?"true":"false")+"\n");
  };
  const request={method:"GET",headers:{host:"rlfaster.fr",cookie},query:{pair:hash}};
  let out=res();await auth(request,out);assert.equal(out.code,302);
  const target=new URL(out.url);assert.equal(target.origin,"https://steamcommunity.com");
  const ret=target.searchParams.get("openid.return_to"), state=new URL(ret).searchParams.get("state");
  const c=out.headers["Set-Cookie"][0].split(";")[0];
  const callback={...request,headers:{...request.headers,cookie:cookie+"; "+c},query:{state,...assertion(ret)}};
  let result=res();await auth(callback,result);assert.equal(checked,1);assert.match(result.url,/steam=verified$/);
  const proofCookie=result.headers["Set-Cookie"][1].split(";")[0];assert.equal(steam.readProof({headers:{cookie:proofCookie}},hash,sessionHash),id);
  valid=false;result=res();await auth(callback,result);assert.match(result.url,/steam=failed$/);
  result=res();await auth({...callback,query:{...callback.query,state:"wrong"}},result);assert.equal(result.code,403);assert.equal(checked,2);
});
test("pair endpoint never trusts a provided Steam ID or unsigned success marker",async()=>{
  let saved=null, conflict=false;
  global.fetch=async (url,opt)=>{
    if(String(url).includes("/epic_sessions?")) return Response.json([{epic_account_id:"account-A"}]);
    if(!opt.method)return Response.json([]);
    saved=JSON.parse(opt.body);return conflict?new Response("duplicate",{status:409}):Response.json([{expires_at:saved.expires_at}]);
  };
  const req={method:"POST",headers:{cookie,origin:"https://rlfaster.fr","content-type":"application/json"},body:{pairing_hash:hash,replace_existing:false,platform:"steam"}};
  let out=res();await pair(req,out);assert.equal(out.code,403);assert.equal(saved,null);
  out=res();await pair({...req,body:{...req.body,verified_steam_id:id}},out);assert.equal(out.code,400);
  out=res();await pair({...req,headers:{...req.headers,cookie:cookie+"; "+proof()}},out);assert.equal(out.code,200);assert.equal(saved.verified_steam_id,id);assert(!JSON.stringify(out.body).includes(id));
  conflict=true;out=res();await pair({...req,headers:{...req.headers,cookie:cookie+"; "+proof()}},out);assert.equal(out.code,409);
});
test("Steam ranks require the verified Steam fingerprint; Epic ranks remain compatible",async()=>{
  let stored=0, verified=id;
  global.fetch=async(url,opt)=>{
    if(String(url).includes("/rocket_league_connector_tokens?"))return Response.json([{epic_account_id:"account-A",verified_steam_id:verified,expires_at:new Date(Date.now()+60000).toISOString()}]);
    assert(String(url).endsWith("/rpc/rlfaster_store_rank_observation")); assert.equal(JSON.parse(opt.body).p_account,"account-A");stored++;return Response.json(true);
  };
  const digest=x=>crypto.createHash("sha256").update(x).digest("hex");
  const body={kind:"rank_observation",playlist_id:11,rank_tier:15,mmr:965,observed_at:new Date().toISOString(),account_fingerprint:digest("steam:"+id)};
  const req={method:"POST",headers:{authorization:"Bearer "+raw},body};
  let out=res();await ingest(req,out);assert.equal(out.code,200);
  out=res();await ingest({...req,body:{...body,account_fingerprint:digest("steam:76561198000000002")}},out);assert.equal(out.code,403);
  verified=null;out=res();await ingest(req,out);assert.equal(out.code,403);
  out=res();await ingest({...req,body:{...body,account_fingerprint:digest("account-a")}},out);assert.equal(out.code,200);assert.equal(stored,2);
});
