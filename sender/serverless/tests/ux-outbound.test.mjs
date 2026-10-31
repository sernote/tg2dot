import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../tgcloud/lib/ux-contract.js';
import { fixture, T, route, content } from './helpers/ux-outbound-fixture.mjs';
const mutations = f => f.calls.filter(c => c.method !== 'getMe');
test('rich reply sends once and completion rich edit uses original confirmed target and thread', async t => {
  const f = await fixture(t);
  assert.equal((await f.call()).status, 'sent');
  assert.equal((await f.call()).replayed, true);
  assert.equal((await f.call('complete')).status, 'sent');
  assert.deepEqual(mutations(f).map(c => c.method), ['sendRichMessage', 'editMessageText']);
  for (const c of mutations(f)) {
    assert.equal(c.p.message_thread_id, 7);
    assert.equal(c.p.text, undefined);
    assert.ok(c.p.rich_message);
    assert.equal(Object.hasOwn(c.p, 'link_preview_options'), false, 'rich wire stays within the reviewed field subset');
  }
  const rich_message = { blocks: [{ type: 'paragraph', text: [{ type: 'bold', text: ['Answer'] }] }], skip_entity_detection: true };
  assert.deepEqual(mutations(f)[0].p, { chat_id: 10001, message_thread_id: 7, rich_message, reply_parameters: { message_id: 701, allow_sending_without_reply: false } });
  assert.deepEqual(mutations(f)[1].p, { chat_id: 10001, message_thread_id: 7, message_id: 900, rich_message });
  assert.equal(mutations(f)[1].p.message_id, 900);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n, 2);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n, 2);
});
test('same text with different rich structure conflicts without sending', async t => {
  const f = await fixture(t);
  await f.call();
  assert.equal((await f.call('reply', content(false))).code, 'reply_already_attempted_with_other_text');
  assert.equal(mutations(f).length, 1);
});
for (const mode of ['timeout', 'reject', 'malformed']) test(`rich ${mode} stays fenced without plain fallback`, async t => {
  const f = await fixture(t, {
    mode
  });
  assert.equal((await f.call()).status, mode === 'reject' ? 'rejected' : 'ambiguous');
  assert.equal((await f.call()).replayed, true);
  assert.deepEqual(mutations(f).map(c => c.method), ['sendRichMessage']);
});
test('explicit richUnsupported chooses deterministic plain before reservation; oversized fallback reserves nothing', async t => {
  const f = await fixture(t, {
    richSupported: false
  });
  assert.equal((await f.call()).status, 'sent');
  assert.equal(mutations(f)[0].method, 'sendMessage');
  assert.equal(mutations(f)[0].p.text, 'Answer');
  const g = await fixture(t, {
    richSupported: false
  });
  assert.equal((await g.call('reply', content(true, 'x'.repeat(4001)))).code, 'rich_fallback_too_long');
  assert.equal(mutations(g).length, 0);
  assert.equal(g.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n, 0);
});
test('legacy primary sent/rejected/ambiguous is never upgraded to v2', async t => {
  for (const state of ['sent', 'rejected', 'ambiguous']) {
    const f = await fixture(t);
    f.sql.prepare('INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES(?,?,?,?,?,?,?)').run('reply:90001:501', 'reply', 'owner-a', createHash('sha256').update('Answer').digest('hex'), state, T, 900);
    assert.equal((await f.call()).code, 'reply_already_attempted_with_other_text');
    assert.equal(mutations(f).length, 0);
    assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n, 0);
  }
});
test('incomplete v2 metadata remains fenced and cannot adopt an interrupted reservation', async t => {
  const f = await fixture(t);
  f.sql.prepare('INSERT INTO dot_bridge_ux_attempts VALUES(?,2,?,?,?,NULL)').run('reply:90001:501', 'a'.repeat(64), canonicalJson(route), 'rich');
  assert.equal((await f.call()).ok, false);
  assert.equal(mutations(f).length, 0);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n, 0);
});
test('question sends projected rich prompt and owner-bound keyboard once', async t => {
  const f = await fixture(t);
  const send=f.api.sendRichMessage;f.api.sendRichMessage=async p=>({...await send(p),from:{id:90001,is_bot:true},reply_markup:p.reply_markup});
  const r = await f.call('reply', content(), {
    question: {
      question_key: 'q',
      options: [{
        option_id: 'yes',
        label: 'Yes'
      }],
      expires_in_seconds: 30
    }
  });
  assert.equal(r.status, 'sent');
  assert.equal(mutations(f).length, 1);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n, 1);
  assert.equal(f.sql.prepare('SELECT state FROM dot_bridge_questions').get().state,'open');
});
test('internal resolver is exact read-only DB-only and never a public tool', async t => {
  const f = await fixture(t),
    before = f.sql.prepare('SELECT total_changes() n').get().n;
  const resolved = await f.runtime({
    operation: 'resolve_ux_payload',
    args: {
      operation: 'notify',
      notification_key: 'n',
      topic_key: 'telegram_topic_7',
      content: content()
    }
  }, f.ctx);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.payload.route.thread_id, 7);
  assert.equal(f.sql.prepare('SELECT total_changes() n').get().n, before);
  assert.equal(f.calls.length, 0);
  for (const args of [{
    operation: 'reply',
    content:content(),
    thread_id: 7
  }, {
    operation: 'notify',
    notification_key: 'n',
    content:content(),
    topic_key: 7
  }]) assert.equal((await f.runtime({
    operation: 'resolve_ux_payload',
    args
  }, {
    ...f.ctx,
    ...(args.operation==='notify'?{}:{receipt_proof:f.proof})
  })).ok, false);
});
test('new legacy text with v2 proof keeps text hash/wire and immutable original route for completion', async t => {
  const f = await fixture(t),
    ctx = {
      ...f.ctx,
      receipt_proof: f.proof
    };
  assert.equal((await f.runtime({
    operation: 'reply',
    args: {
      text: 'Answer'
    }
  }, ctx)).status, 'sent');
  const row = f.sql.prepare('SELECT * FROM dot_bridge_ux_attempts').get();
  assert.equal(row.payload_version, 2);
  assert.equal(row.route_json, canonicalJson(route));
  assert.equal(f.sql.prepare('SELECT text_hash FROM dot_bridge_attempts').get().text_hash, createHash('sha256').update('Answer').digest('hex'));
  assert.equal((await f.runtime({
    operation: 'reply',
    args: {
      text: 'Answer'
    }
  }, ctx)).replayed, true);
  assert.equal((await f.runtime({
    operation: 'complete',
    args: {
      text: 'Done'
    }
  }, ctx)).status, 'sent');
  assert.deepEqual(mutations(f).map(c => c.method), ['sendMessage', 'editMessageText']);
  assert.deepEqual(mutations(f)[0].p, { chat_id: 10001, message_thread_id: 7, text: 'Answer', reply_parameters: { message_id: 701, allow_sending_without_reply: false }, link_preview_options: { is_disabled: true } });
  assert.deepEqual(mutations(f)[1].p, { chat_id: 10001, message_thread_id: 7, message_id: 900, text: 'Done', link_preview_options: { is_disabled: true } });
  assert.equal(mutations(f)[1].p.message_id, 900);
  assert.equal(mutations(f)[1].p.message_thread_id, 7);
});
test('pre-existing plain topic primary without sidecar cannot route a new completion', async t => {
  const f = await fixture(t);
  f.sql.prepare('INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES(?,?,?,?,?,?,?)').run('reply:90001:501', 'reply', 'owner-a', 'a'.repeat(64), 'sent', T, 900);
  assert.equal((await f.runtime({
    operation: 'complete',
    args: {
      text: 'Done'
    }
  }, {
    ...f.ctx,
    receipt_proof: f.proof
  })).code, 'confirmed_reply_required');
  assert.equal(mutations(f).length, 0);
});
test('legacy text completion may follow rich confirmed reply without taking caller route', async t => {
  const f = await fixture(t);
  assert.equal((await f.call()).status, 'sent');
  const v1 = {
    ...f.proof,
    v: 1
  };
  delete v1.route;
  delete v1.source;
  assert.equal((await f.runtime({
    operation: 'complete',
    args: {
      text: 'Done'
    }
  }, {
    ...f.ctx,
    receipt_proof: v1
  })).status, 'sent');
  assert.equal(mutations(f).at(-1).p.message_thread_id, 7);
  assert.equal(mutations(f).at(-1).p.message_id, 900);
});
test('official full rich returned-object fixture confirms semantics instead of input/output byte identity', async t => {
  const {
      readFileSync
    } = await import('node:fs'),
    wire = JSON.parse(readFileSync(new URL('./fixtures/ux-rich-wire.json', import.meta.url), 'utf8'));
  const f = await fixture(t);
  f.api.sendRichMessage = async p => {
    f.calls.push({
      method: 'sendRichMessage',
      p
    });
    return {
      ...wire.message,
      message_id: 900,
      message_thread_id: 7,
      chat: {
        id: 10001,
        type: 'private'
      }
    };
  };
  assert.equal((await f.call('reply', {
    kind: 'rich',
    blocks: wire.blocks
  })).status, 'sent');
  assert.equal(mutations(f).length, 1);
});
for (const changed of ['thread', 'target', 'mark']) test(`rich returned ${changed} mismatch remains ambiguous without fallback`, async t => {
  const f = await fixture(t);
  f.api.sendRichMessage = async p => {
    f.calls.push({
      method: 'sendRichMessage',
      p
    });
    return {
      message_id: changed === 'target' ? 0 : 900,
      message_thread_id: changed === 'thread' ? 8 : 7,
      chat: {
        id: 10001,
        type: 'private'
      },
      rich_message: {
        blocks: changed === 'mark' ? [{
          type: 'paragraph',
          text: ['Answer']
        }] : p.rich_message.blocks
      }
    };
  };
  assert.equal((await f.call()).status, 'ambiguous');
  assert.equal((await f.call()).replayed, true);
  assert.equal(mutations(f).length, 1);
});
test('native independently closes resolve/send readiness and route races before reservation', async t => {
  for (const change of ['disabled', 'closed']) {
    const f = await fixture(t);
    const resolved = await f.runtime({
      operation: 'resolve_ux_payload',
      args: {
        operation: 'reply',
        content: content()
      }
    }, {
      ...f.ctx,
      receipt_proof: f.proof
    });
    assert.equal(resolved.ok, true);
    f.sql.exec(change === 'disabled' ? 'UPDATE dot_bridge_ux_config SET enabled=0' : "UPDATE dot_bridge_topics SET state='closed'");
    const r = await f.runtime({
      operation: 'reply',
      args: {
        payload: resolved.payload,
        payload_sha256: resolved.payload_sha256
      }
    }, {
      ...f.ctx,
      receipt_proof: f.proof
    });
    assert.equal(r.ok, false);
    assert.equal(mutations(f).length, 0);
    assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n, 0);
  }
});
for (const phase of ['metadata', 'primary']) test(`committed ${phase} reservation acknowledgement loss respects first-primary ownership`, async t => {
  let armed = false;
  const f = await fixture(t, {
    wrapDb: db => ({
      ...db,
      async run(q, p) {
        const result = await db.run(q, p);
        if (armed && q.startsWith('INSERT OR IGNORE INTO ' + (phase === 'metadata' ? 'dot_bridge_ux_attempts' : 'dot_bridge_attempts'))) {
          armed = false;
          throw Error('lost acknowledgement');
        }
        return result;
      }
    })
  });
  armed = true;
  assert.equal((await f.call()).ok, false);
  assert.equal(mutations(f).length, 0);
  assert.equal((await f.call()).ok, phase==='metadata');
  assert.equal(mutations(f).length, phase==='metadata'?1:0);
  assert.equal((await f.call()).ok,phase==='metadata');
  assert.equal(mutations(f).length,phase==='metadata'?1:0);
});
test('confirmed original route is retained when UX readiness is disabled, without enabling new sends', async t => {
  const f = await fixture(t);
  assert.equal((await f.call()).status, 'sent');
  f.sql.exec('UPDATE dot_bridge_ux_config SET enabled=0');
  assert.equal((await f.call()).replayed, true);
  assert.equal((await f.call('complete')).code, 'ux_not_active');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_ux_attempts').get().n, 1);
  assert.equal(mutations(f).length, 1);
});

for (const enabled of [0,1]) test(`legacy notification respects retained topic cutoff with UX enabled=${enabled}`,async t=>{
  const f=await fixture(t);f.sql.prepare('UPDATE dot_bridge_ux_config SET enabled=?').run(enabled);
  const invoke=key=>f.runtime({operation:'notify',args:{notification_key:key,text:'Legacy'}},f.ctx);
  assert.equal((await invoke('fresh')).code,'topic_route_required');
  assert.equal(f.calls.length,0);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM dot_bridge_attempts').get().n,0);
  for(const state of ['sent','rejected','ambiguous']) {
    f.sql.prepare('INSERT INTO dot_bridge_attempts(attempt_key,kind,owner_id,text_hash,state,attempted_at,telegram_message_id) VALUES(?,?,?,?,?,?,?)').run('notify:'+state,'notify','owner-a',createHash('sha256').update('Legacy').digest('hex'),state,T,900);
    const result=await invoke(state);assert.equal(result.status,state);assert.equal(result.replayed,true);
  }
  assert.equal(f.calls.length,0);
});
for(const richSupported of [true,false])for(const [label,target,success] of [
  ['absent',undefined,true],['id only',{message_id:701},true],
  ['full valid',{message_id:701,chat:{id:10001,type:'private'},message_thread_id:7,is_topic_message:true},true],
  ['wrong id',{message_id:999999},false],['zero id',{message_id:0},false],['missing id',{},false],['null',null,false],
  ['wrong chat',{message_id:701,chat:{id:9,type:'private'}},false],['malformed chat',{message_id:701,chat:null},false],
  ['wrong chat type',{message_id:701,chat:{id:10001,type:'group'}},false],['wrong topic',{message_id:701,message_thread_id:8},false],
  ['malformed topic',{message_id:701,message_thread_id:null},false],['contradictory topic flag',{message_id:701,is_topic_message:false},false]
])test(`returned reply target ${label} ${richSupported?'rich':'deterministic plain'} confirmation`,async t=>{
  const f=await fixture(t,{richSupported});const method=richSupported?'sendRichMessage':'sendMessage',send=f.api[method];
  f.api[method]=async p=>({...await send(p),...(target===undefined?{}:{reply_to_message:target})});
  assert.equal((await f.call()).status,success?'sent':'ambiguous');
  assert.equal((await f.call()).replayed,true);assert.deepEqual(mutations(f).map(c=>c.method),[method]);
});
