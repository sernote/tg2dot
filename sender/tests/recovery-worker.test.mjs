import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRecoveryWorker,RECOVERY_URL} from '../recovery-worker/index.mjs';

const key='73'.repeat(32), now=1793448000000;
const env={RECOVERY_ENABLED:'true',RECOVERY_HMAC_KEY:key,SITE_SERVICE_ACCESS_BEARER:'synthetic-private-site-token'};
const sign=body=>createHmac('sha256',Buffer.from(key,'hex')).update('telegram-recovery-ack-v1.POST.'+RECOVERY_URL+'.'+body).digest('hex');
function fixture(overrides={}){
 const requests=[],logs=[];
 const worker=createRecoveryWorker({now:()=>now,crypto:webcrypto,log:value=>logs.push(value),fetcher:async(url,options)=>{
  requests.push({url,options});
  const wake=JSON.parse(options.body);
  const value={v:1,wake_id:wake.wake_id,issued_at:now/1000,ok:true,code:'progress',drains:3,accepted_count:9,rejected_count:0};
  if(overrides.ack)Object.assign(value,overrides.ack);
  const body=JSON.stringify(value),response=new Response(body,{status:overrides.status??200,headers:{'X-Telegram-Recovery-Ack':overrides.signature??(overrides.signer??sign)(body)}});
  Object.defineProperty(response,'url',{value:overrides.url??url});
  return response;
 },...overrides.deps});
 return {requests,logs,run:(variables=env)=>worker.scheduled({cron:'* * * * *',scheduledTime:now},variables),worker};
}
test('Worker is scheduled only, disabled by default, with no configured cron',async()=>{
 const f=fixture();assert.equal('fetch' in f.worker,false);
 for(const flag of [undefined,'false',true,'1'])assert.equal((await f.run({...env,RECOVERY_ENABLED:flag})).code,'disabled');
 assert.equal(f.requests.length,0);
 const config=JSON.parse(readFileSync(new URL('../recovery-worker/wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(config.vars.RECOVERY_ENABLED,'false');assert.deepEqual(config.triggers?.crons??[],[]);
});
test('scheduled invocation sends one narrow signed request to the fixed private Sender',async()=>{
 const f=fixture(),result=await f.run({...env,RECOVERY_URL:'https://attacker.invalid/',TGCLOUD_MANAGEMENT_TOKEN:'must-not-leave-worker'});
 assert.equal(result.ok,true);assert.equal(result.code,'acknowledged');assert.equal(f.requests.length,1);
 const {url,options}=f.requests[0],body=JSON.parse(options.body);
 assert.equal(url,RECOVERY_URL);assert.equal(url,'https://sender.example.invalid/api/telegram-recovery');
 assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert.ok(options.signal instanceof AbortSignal);
 assert.deepEqual(Object.keys(body),['v','wake_id','issued_at']);assert.equal(body.v,1);assert.match(body.wake_id,/^[a-f0-9]{64}$/);assert.equal(body.issued_at,now/1000);
 const headers=new Headers(options.headers);assert.equal(headers.get('OAI-Sites-Authorization'),'Bearer '+env.SITE_SERVICE_ACCESS_BEARER);
 assert.equal(headers.get('X-Telegram-Recovery-Signature'),createHmac('sha256',Buffer.from(key,'hex')).update('telegram-recovery-wake-v1.POST.'+RECOVERY_URL+'.'+options.body).digest('hex'));
 assert.equal(JSON.stringify(f.requests).includes('must-not-leave-worker'),false);
 assert.deepEqual(f.logs,[result]);assert.equal(JSON.stringify(f.logs).includes(env.SITE_SERVICE_ACCESS_BEARER),false);
});
test('new scheduled handlers use fresh cryptographic wake IDs',async()=>{
 const a=fixture(),b=fixture();await a.run();await b.run();assert.notEqual(JSON.parse(a.requests[0].options.body).wake_id,JSON.parse(b.requests[0].options.body).wake_id);
});
test('missing or malformed secrets fail before network activity',async()=>{
 for(const changes of [{RECOVERY_HMAC_KEY:''},{RECOVERY_HMAC_KEY:'g'.repeat(64)},{RECOVERY_HMAC_KEY:'73'},{RECOVERY_HMAC_KEY:'AB'.repeat(32)},{SITE_SERVICE_ACCESS_BEARER:''},{SITE_SERVICE_ACCESS_BEARER:'bad\r\nvalue'}]){
  const f=fixture();assert.equal((await f.run({...env,...changes})).code,'configuration_invalid');assert.equal(f.requests.length,0);
 }
});
for(const [name,overrides] of Object.entries({
 'unsigned ACK':{signature:''},'wrong signature':{signature:'00'.repeat(32)},'wrong wake ID':{ack:{wake_id:'00'.repeat(32)}},
 'old ACK':{ack:{issued_at:now/1000-91}},'future ACK':{ack:{issued_at:now/1000+91}},'wrong version':{ack:{v:2}},
 'malformed counts':{ack:{drains:4}},'unknown field':{ack:{delivered:true}},'HTTP outcome mismatch':{status:503},
 'changed final origin':{url:'https://attacker.invalid/api/telegram-recovery'},
}))test('rejects '+name+' without resending',async()=>{
 const f=fixture(overrides),result=await f.run();assert.equal(result.ok,false);assert.equal(result.code,'ack_invalid');assert.equal(f.requests.length,1);
});
for(const domain of ['telegram-recovery-ack-v1.','telegram-recovery-ack-v1.GET.'+RECOVERY_URL+'.','telegram-recovery-ack-v1.POST.https://other.invalid/api/telegram-recovery.'])
 test('rejects ACK signed for wrong method or origin domain: '+domain,async()=>{
  const f=fixture({signer:body=>createHmac('sha256',Buffer.from(key,'hex')).update(domain+body).digest('hex')});
  assert.equal((await f.run()).code,'ack_invalid');assert.equal(f.requests.length,1);
 });
test('authenticated rejection is reported without claiming delivery or retrying',async()=>{
 const f=fixture({status:409,ack:{ok:false,code:'rate_limited',drains:0,accepted_count:0}}),result=await f.run();
 assert.deepEqual(result,{ok:false,code:'sender_rejected',sender_code:'rate_limited',drains:0,accepted_count:0,rejected_count:0});assert.equal(f.requests.length,1);
});
test('network failure has an uncertain outcome and no inline retry or error leakage',async()=>{
 let calls=0;const f=fixture({deps:{fetcher:async()=>{calls++;throw Error('secret='+key);}}});
 assert.deepEqual(await f.run(),{ok:false,code:'outcome_unknown'});assert.equal(calls,1);assert.equal(JSON.stringify(f.logs).includes(key),false);
});
test('whole deadline bounds a fetch that ignores abort, without resending',async()=>{
 let calls=0,signal;const f=fixture({deps:{timeoutMs:10,fetcher:async(_url,options)=>{calls++;signal=options.signal;return new Promise(()=>{});}}});
 assert.deepEqual(await f.run(),{ok:false,code:'outcome_unknown'});assert.equal(calls,1);assert.equal(signal.aborted,true);
});
test('whole deadline also bounds a stalled response stream',async()=>{
 const f=fixture({deps:{timeoutMs:10,fetcher:async()=>new Response(new ReadableStream({start(){}}),{headers:{'X-Telegram-Recovery-Ack':'00'.repeat(32)}})}});
 assert.deepEqual(await f.run(),{ok:false,code:'outcome_unknown'});
});
test('oversized ACK is rejected before JSON parsing',async()=>{
 const f=fixture({deps:{fetcher:async()=>new Response(' '.repeat(4097),{headers:{'X-Telegram-Recovery-Ack':'00'.repeat(32)}})}});
 assert.equal((await f.run()).code,'ack_invalid');
});
