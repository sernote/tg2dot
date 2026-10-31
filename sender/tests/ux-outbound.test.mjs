import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validBridgeArgs, bridgeTools } from '../lib/telegram-bridge.mjs';
import { validNotificationArgs, notificationTools } from '../lib/telegram-notifications.mjs';
import { runServerlessRuntime } from '../lib/serverless-runtime-adapter.mjs';
import { runtimeSources } from '../lib/serverless-runtime-bundle.mjs';
import { fixture as nativeFixture } from '../serverless/tests/helpers/ux-outbound-fixture.mjs';
import { compilePayload } from '../serverless/tgcloud/lib/ux-contract.js';
import { database } from './helpers/database.mjs';
const content = {
  kind: 'rich',
  blocks: [{
    type: 'paragraph',
    text: [{
      type: 'strong',
      children: [{
        type: 'text',
        text: 'Answer'
      }]
    }]
  }]
};
const T = 1792926000,
  bound = {
    bot_id: 90001,
    chat_id: 10001,
    sender_id: 10001
  },
  proof = {
    v: 2,
    ...bound,
    message_id: 701,
    update_id: 501,
    message_date: T,
    received_at: T,
    text_sha256: createHash('sha256').update('Hello').digest('hex'),
    route: {
      kind: 'topic',
      thread_id: 7
    },
    source: {
      kind: 'message'
    }
  };
function fixture(t, {
  native,
  lose
} = {}) {
  const f = database();
  t.after(() => f.sql.close());
  f.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run('owner-a');
  f.sql.prepare('INSERT INTO telegram_binding VALUES(1,?,?,?,?,?,?,?,?)').run('owner-a', 90001, 10001, 10001, 1, 1, 'fixed', 1);
  f.sql.exec("INSERT INTO telegram_serverless_route_state VALUES(1,'owner-a','active'); INSERT INTO telegram_ux_feature_state(singleton,user_id,enabled,question_admission_enabled) VALUES(1,'owner-a',1,1)");
  const calls = [];
  const call = (args = {
    content
  }, options = {}) => runServerlessRuntime('reply', args, {
    db: f.DB,
    userId: 'owner-a',
    bound,
    proof,
    token: 'app123:synthetic_secret',
    sources: runtimeSources,
    now: () => T * 1000,
    fetcher: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (native) {
        const result = await native.runtime(body.args, body.ctx);
        if (lose?.(body, result)) throw Error('lost response');
        return Response.json({
          ok: true,
          result: {
            result
          }
        });
      }
      if (body.args.operation === 'resolve_ux_payload') {
        const payload = {
          v: 2,
          operation: 'reply',
          request_key: '90001:501',
          route: proof.route,
          reply_message_id: 701,
          content: body.args.args.content,
          question: null
        };
        return Response.json({
          ok: true,
          result: {
            result: {
              ok: true,
              payload,
              payload_sha256: (await compilePayload(payload)).payload_sha256
            }
          }
        });
      }
      return Response.json({
        ok: true,
        result: {
          result: {
            ok: true,
            status: 'sent',
            telegram_message_id: 900
          }
        }
      });
    },
    ...options
  });
  return {
    ...f,
    calls,
    call
  };
}
test('public content args remain mutually exclusive and selectors fail closed', () => {
  const receipt = 'r'.repeat(100);
  assert.equal(validBridgeArgs('telegram_reply_to_bridge', {
    receipt,
    content
  }), true);
  assert.equal(validBridgeArgs('telegram_complete_bridge_request', {
    receipt,
    content
  }), true);
  assert.equal(validNotificationArgs('telegram_send_owner_message', {
    notification_key: 'n',
    content,
    topic_key: 'telegram_topic_7'
  }), true);
  for (const args of [{
    receipt,
    content,
    text: 'x'
  }, {
    receipt,
    content,
    message_thread_id: 7
  }]) assert.equal(validBridgeArgs('telegram_reply_to_bridge', args), false);
});
test('rich adapter uses original transport key with explicit immutable v2 sidecar and locally replays', async t => {
  const f = fixture(t);
  assert.equal((await f.call()).result.status, 'sent');
  assert.equal((await f.call()).result.replayed, true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].args.args.payload.content.kind, 'rich');
  assert.equal(f.calls[1].args.args.payload.route.thread_id, 7);
  assert.equal(f.sql.prepare("SELECT key FROM telegram_serverless_transport WHERE operation='reply'").get().key, 'event:90001:501/reply');
  assert.equal(f.sql.prepare('SELECT payload_version FROM telegram_ux_attempt_metadata').get().payload_version, 2);
  const changed = {
    kind: 'rich',
    blocks: [{
      type: 'paragraph',
      text: [{
        type: 'text',
        text: 'Answer'
      }]
    }]
  };
  assert.equal((await f.call({
    content: changed
  })).result.code, 'reply_already_attempted_with_other_text');
  assert.equal(f.calls.length, 2);
});
test('old primary attempt cannot acquire v2 sidecar even when no metadata exists', async t => {
  const f = fixture(t);
  f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES(?,?,?,?,?,?,?,?,'now','now')").run('event:90001:501', 'event:90001:501', 'owner-a', 'event', 'owner', null, 'owned', null);
  f.sql.prepare("INSERT INTO telegram_serverless_transport VALUES(?,?,?,?,?,?,?,?,'now','now')").run('event:90001:501/reply', 'event:90001:501', 'owner-a', 'event', 'reply', 'old', 'ambiguous', null);
  assert.equal((await f.call()).result.code, 'reply_already_attempted_with_other_text');
  assert.equal(f.calls.length, 0);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_ux_attempt_metadata').get().n, 0);
});
test('plain text with verified v2 proof preserves text hash and adds explicit local payload route before send', async t => {
  const native = await nativeFixture(t),
    f = fixture(t, {
      native
    });
  f.sql.exec('UPDATE telegram_ux_feature_state SET enabled=0');
  assert.equal((await f.call({
    text: 'Plain'
  })).result.status, 'sent');
  assert.equal(f.sql.prepare('SELECT payload_version FROM telegram_ux_attempt_metadata').get().payload_version, 2);
  assert.equal(f.calls.at(-1).args.args.text, 'Plain');
});
test('disabled content and question reject before transport reservation or network', async t => {
  const f = fixture(t);
  f.sql.exec('UPDATE telegram_ux_feature_state SET enabled=0');
  assert.equal((await f.call()).result.code, 'ux_not_active');
  assert.equal(f.calls.length, 0);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_serverless_transport').get().n, 0);
  const g = fixture(t);g.sql.exec('UPDATE telegram_ux_feature_state SET enabled=0');
  assert.equal((await g.call({
    content,
    question: {
      question_key: 'q',
      options: [{
        option_id: 'yes',
        label: 'Yes'
      }],
      expires_in_seconds: 30
    }
  })).result.code, 'ux_not_active');
  assert.equal(g.sql.prepare('SELECT count(*) n FROM telegram_serverless_transport').get().n, 0);
});
test('completion lost response reconciles original resolved target without resending or losing payload identity', async t => {
  const native = await nativeFixture(t),
    f = fixture(t, {
      native,
      lose: body => body.args.operation === 'complete'
    });
  assert.equal((await f.call()).result.status, 'sent');
  const call = () => runServerlessRuntime('complete', {
    content
  }, {
    db: f.DB,
    userId: 'owner-a',
    bound,
    proof,
    token: 'app123:synthetic_secret',
    sources: runtimeSources,
    now: () => T * 1000,
    fetcher: async (url, init) => {
      const body = JSON.parse(init.body);
      f.calls.push(body);
      const result = await native.runtime(body.args, body.ctx);
      if (body.args.operation === 'complete') throw Error('lost edit response');
      return Response.json({
        ok: true,
        result: {
          result
        }
      });
    }
  });
  assert.equal((await call()).result.status, 'ambiguous');
  const metadata = f.sql.prepare("SELECT * FROM telegram_ux_attempt_metadata WHERE transport_key LIKE '%/complete'").get();
  assert.equal(metadata.reply_message_id, 900);
  assert.equal((await call()).result.status, 'sent');
  assert.equal((await call()).result.replayed, true);
  assert.equal(native.calls.filter(c => c.method === 'editMessageText').length, 1);
});
test('populated 0014 migration preserves existing transport and leaves old metadata target unknown', async t => {
  const {
      DatabaseSync
    } = await import('node:sqlite'),
    {
      readFileSync,
      readdirSync
    } = await import('node:fs');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  for (const file of readdirSync(new URL('../drizzle/', import.meta.url)).filter(n => n.endsWith('.sql') && !n.startsWith('0014')).sort()) sql.exec(readFileSync(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
  sql.exec("INSERT INTO telegram_serverless_transport VALUES('old','old','owner-a','event','reply','hash','ambiguous',NULL,'then','then'); INSERT INTO telegram_ux_attempt_metadata VALUES('old','owner-a',2,'hash','{}','plain',NULL)");
  const before = JSON.stringify(sql.prepare('SELECT * FROM telegram_serverless_transport').all());
  sql.exec(readFileSync(new URL('../drizzle/0014_ux_attempt_target.sql', import.meta.url), 'utf8'));
  assert.equal(JSON.stringify(sql.prepare('SELECT * FROM telegram_serverless_transport').all()), before);
  assert.equal(sql.prepare('SELECT reply_message_id FROM telegram_ux_attempt_metadata').get().reply_message_id, null);
});
test('opaque changed topic key conflicts on local replay without routing authority or new request', async t => {
  const native = await nativeFixture(t),
    f = fixture(t, {
      native
    }),
    call = args => runServerlessRuntime('notify', args, {
      db: f.DB,
      userId: 'owner-a',
      bound,
      token: 'app123:synthetic_secret',
      sources: runtimeSources,
      now: () => T * 1000,
      fetcher: async (url, init) => {
        const body = JSON.parse(init.body);
        f.calls.push(body);
        return Response.json({
          ok: true,
          result: {
            result: await native.runtime(body.args, body.ctx)
          }
        });
      }
    });
  const args = {
    notification_key: 'n',
    content,
    topic_key: 'telegram_topic_7'
  };
  assert.equal((await call(args)).result.status, 'sent');
  const count = f.calls.length;
  assert.equal((await call({
    ...args,
    topic_key: 'another_approved_key'
  })).result.code, 'notification_key_content_mismatch');
  assert.equal(f.calls.length, count);
  assert.equal(native.calls.filter(c => c.method === 'sendRichMessage').length, 1);
});
test('internal resolution never appears as a public bridge or notification tool', () => {
  assert.equal([...bridgeTools, ...notificationTools].some(t => t.name.includes('resolve_ux_payload')), false);
});
test('incomplete local metadata is never repaired from a new caller route or target', async t => {
  const f = fixture(t);
  f.sql.prepare('INSERT INTO telegram_ux_attempt_metadata(transport_key,user_id,payload_version,payload_sha256,route_json,content_kind,question_id) VALUES(?,?,2,?,?,?,NULL)').run('event:90001:501/reply', 'owner-a', 'a'.repeat(64), JSON.stringify(proof.route), 'rich');
  assert.equal((await f.call()).result.ok, false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_serverless_transport').get().n, 0);
  assert.equal(f.sql.prepare('SELECT reply_message_id FROM telegram_ux_attempt_metadata').get().reply_message_id, null);
});
test('disabled rich readiness prevents even native-source loading on a never-attempted key', async t => {
  const f = fixture(t);
  f.sql.exec('UPDATE telegram_ux_feature_state SET enabled=0');
  let loads = 0;
  assert.equal((await f.call({
    content
  }, {
    loadNativeSources: async () => {
      loads++;
      throw Error('not allowed');
    }
  })).result.code, 'ux_not_active');
  assert.equal(loads, 0);
});

test('mismatched native resolver content is independently rejected before local reservation', async t => {
  const f = fixture(t);
  const result = await f.call({ content }, { fetcher: async () => {
    const payload = { v: 2, operation: 'reply', request_key: '90001:501', route: proof.route, reply_message_id: 701, content: { kind: 'plain', text: 'Substituted' }, question: null };
    return Response.json({ ok: true, result: { result: { ok: true, payload, payload_sha256: (await compilePayload(payload)).payload_sha256 } } });
  } });
  assert.equal(result.result.code, 'serverless_response_invalid');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_serverless_transport').get().n, 0);
});

test('real Sender adapter and native question share the exact projected payload hash, stored tokens and one send',async t=>{
 const native=await nativeFixture(t);const send=native.api.sendMessage;native.api.sendMessage=async p=>({...await send(p),date:T,from:{id:90001,is_bot:true},reply_markup:p.reply_markup});const f=fixture(t,{native});
 const args={content:{kind:'plain',text:'Choose'},question:{question_key:'question_adapter',options:[{option_id:'yes',label:'Yes'}],expires_in_seconds:30}};
 assert.equal((await f.call(args)).result.status,'sent');assert.equal((await f.call(args)).result.replayed,true);
 const local=f.sql.prepare('SELECT * FROM telegram_ux_attempt_metadata').get(),remote=native.sql.prepare('SELECT * FROM dot_bridge_questions').get();assert.equal(local.payload_sha256,remote.payload_sha256);assert.equal(JSON.parse(remote.payload_json).content.text,remote.question_plain);assert.match(remote.question_plain,/Buttons are optional/);assert.equal(native.sql.prepare('SELECT count(*) n FROM dot_bridge_question_options').get().n,1);assert.equal(native.calls.filter(c=>c.method==='sendMessage').length,1);assert.deepEqual(f.calls.map(c=>c.args.operation),['resolve_ux_payload','reply']);
});

for(const enabled of [0,1])test(`public notification through native adapter cannot bypass cutoff enabled=${enabled}`,async t=>{
 const {runNotificationTool}=await import('../lib/telegram-notifications.mjs');const native=await nativeFixture(t),f=fixture(t,{native});
 native.sql.prepare('UPDATE dot_bridge_ux_config SET enabled=?').run(enabled);
 const secret='synthetic_webhook_secret_0123456789abcdef',receiverUrl='https://receiver.example.com/telegram/webhook';
 f.sql.prepare('INSERT INTO telegram_bridge_config VALUES(1,?,?,?,?)').run('owner-a',receiverUrl,createHash('sha256').update(secret).digest('hex'),T);
 const transport=[];const runtime={route:(operation,args,options)=>runServerlessRuntime(operation,args,{...options,token:'app123:synthetic_secret',sources:runtimeSources,fetcher:async(_url,init)=>{const body=JSON.parse(init.body);transport.push(body.args.operation);return Response.json({ok:true,result:{result:await native.runtime(body.args,body.ctx)}});}})};
 const call=notification_key=>runNotificationTool('telegram_send_owner_message',{notification_key,text:'Legacy'},{db:f.DB,userId:'owner-a',token:'90001:'+'a'.repeat(30),secret,receiverUrl,now:()=>T*1000,runtime,fetcher:async()=>{assert.fail('legacy fallback forbidden');}});
 assert.equal((await call('fresh')).code,'topic_route_required');assert.equal(native.calls.length,0);assert.equal(native.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_owner_outbox').get().n,0);
 native.sql.prepare('INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES(?,?,?,?,?,?,?)').run('notify:old','notify','owner-a',createHash('sha256').update('Legacy').digest('hex'),'sent',T,900);
 assert.equal((await call('old')).status,'sent');assert.equal((await call('old')).replayed,true);assert.equal(native.calls.length,0);assert.deepEqual(transport,['notify','notify']);
});
test('Sender question gate rejects new question before native source loading while rich content stays available',async t=>{
 const f=fixture(t);assert.ok(f.sql.prepare("PRAGMA table_info('telegram_ux_feature_state')").all().some(r=>r.name==='question_admission_enabled'),'Sender question gate must exist');f.sql.exec('UPDATE telegram_ux_feature_state SET question_admission_enabled=0');let loads=0;
 const result=await f.call({content:{kind:'plain',text:'Choose'},question:{question_key:'blocked',options:[{option_id:'yes',label:'Yes'}],expires_in_seconds:30}},{loadNativeSources:async()=>{loads++;throw Error('must not load');}});assert.equal(result.result.code,'question_admission_disabled');assert.equal(loads,0);assert.equal(f.calls.length,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_serverless_transport').get().n,0);assert.equal((await f.call()).result.status,'sent');
});
test('Sender question confirmation and replay survive gate closure after native send starts',async t=>{
 const native=await nativeFixture(t);const f=fixture(t,{native});const send=native.api.sendMessage;native.api.sendMessage=async p=>{const response=await send(p);f.sql.exec('UPDATE telegram_ux_feature_state SET question_admission_enabled=0');return {...response,from:{id:90001,is_bot:true},reply_markup:p.reply_markup};};
 const args={content:{kind:'plain',text:'Choose'},question:{question_key:'gate_race',options:[{option_id:'yes',label:'Yes'}],expires_in_seconds:30}};assert.equal((await f.call(args)).result.status,'sent');assert.equal((await f.call(args)).result.replayed,true);assert.equal(native.calls.filter(c=>c.method==='sendMessage').length,1);
});
test('Sender atomic question transport reservation refuses a closing gate race',async t=>{
 const native=await nativeFixture(t);const f=fixture(t,{native});const db={prepare(q){const prepare=(params=[])=>({bind(...p){return prepare(p);},first:()=>f.DB.prepare(q).bind(...params).first(),all:()=>f.DB.prepare(q).bind(...params).all(),async run(){if(q.startsWith('INSERT OR IGNORE INTO telegram_serverless_transport')&&q.includes("'sending'"))f.sql.exec('UPDATE telegram_ux_feature_state SET question_admission_enabled=0');return f.DB.prepare(q).bind(...params).run();}});return prepare();}};
 const args={content:{kind:'plain',text:'Choose'},question:{question_key:'reservation_race',options:[{option_id:'yes',label:'Yes'}],expires_in_seconds:30}};assert.equal((await f.call(args,{db})).result.ok,false);assert.equal(f.sql.prepare("SELECT count(*) n FROM telegram_serverless_transport WHERE operation='reply'").get().n,0);assert.equal(native.calls.filter(c=>c.method==='sendMessage').length,0);
});
