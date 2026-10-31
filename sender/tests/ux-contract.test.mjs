import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  validateRoute, validateContent, validateQuestion, validateReceiptV2, validateRelayV2,
  canonicalJson, compilePayload, choiceDigestProjection, choiceTextSha256,
  relayIdentity, relayPayloadSha256,
} from '../serverless/tgcloud/lib/ux-contract.js';
const clone = v => structuredClone(v);
const route = { kind: 'topic', thread_id: 17 };
const question = { question_key: 'q_1', options: [{ option_id: 'yes', label: 'Да' }, { option_id: 'no', label: 'Нет' }], expires_in_seconds: 86400 };
const payload = { v: 2, operation: 'reply', request_key: '9001:101', route, reply_message_id: 55, content: { kind: 'plain', text: 'Pick 😀' }, question: null };
const table = cells => ({ ...clone(payload), content: { kind: 'rich', blocks: [{ type: 'table', cells: cells.map(row => row.map(text => [{ type: 'text', text }])) }] } });
const choice = { question_id: 'q_1', question_message_id: 55, question_message_date: 100, question_plain: 'Pick 😀', answer_kind: 'button', option_id: 'yes', option_label: 'Да', text: null };
const update = { update_id: 101, callback_query: { id: 'callback1', from: { id: 42, is_bot: false }, data: 'stored-token', message: { message_id: 55, date: 100, chat: { id: 42, type: 'private' }, message_thread_id: 17, from: { id: 9001, is_bot: true }, text: 'Pick 😀' } } };
const relay = { v: 2, update, issued_at: 102, route, choice };
const binding = { bot_id: 9001, chat_id: 42, sender_id: 42 };
const receipt = { v: 2, bot_id: 9001, chat_id: 42, sender_id: 42, message_id: 55, update_id: 101, message_date: 100, received_at: 102, text_sha256: 'a'.repeat(64), route, source: { kind: 'choice', question_id: 'q_1', answer_kind: 'button' } };
const sha = s => createHash('sha256').update(s, 'utf8').digest('hex');
// Hand-ordered fixture JSON, never the production canonicalizer as hash oracle.
const plainPayloadJson = text => '{"content":{"kind":"plain","text":' + JSON.stringify(text) + '},"operation":"reply","question":null,"reply_message_id":55,"request_key":"9001:101","route":{"kind":"topic","thread_id":17},"v":2}';
const questionPayloadJson = '{"content":{"kind":"plain","text":"Pick 😀"},"operation":"reply","question":{"expires_in_seconds":86400,"options":[{"label":"Да","option_id":"yes"},{"label":"Нет","option_id":"no"}],"question_key":"q_1"},"reply_message_id":55,"request_key":"9001:101","route":{"kind":"topic","thread_id":17},"v":2}';
const projectionJson = '{"bot_id":9001,"chat_id":42,"choice":{"answer_kind":"button","option_id":"yes","option_label":"Да","question_id":"q_1","question_message_date":100,"question_message_id":55,"question_plain":"Pick 😀","text":null},"route":{"kind":"topic","thread_id":17},"sender_id":42,"update_id":101,"v":2}';
const relayIdentityJson = '{"choice":{"answer_kind":"button","option_id":"yes","option_label":"Да","question_id":"q_1","question_message_date":100,"question_message_id":55,"question_plain":"Pick 😀","text":null},"route":{"kind":"topic","thread_id":17},"update":{"callback_query":{"data":"stored-token","from":{"id":42,"is_bot":false},"id":"callback1","message":{"chat":{"id":42,"type":"private"},"date":100,"from":{"id":9001,"is_bot":true},"message_id":55,"message_thread_id":17,"text":"Pick 😀"}},"update_id":101},"v":2}';

test('canonical JSON sorts object keys, preserves arrays and validates JSON scalars', () => {
  assert.equal(canonicalJson({ z: [2, 1], a: { z: '😀éЯ', a: true }, n: null }), '{"a":{"a":true,"z":"😀éЯ"},"n":null,"z":[2,1]}');
  const cycle = {}; cycle.self = cycle;
  for (const v of [undefined, NaN, Infinity, 1n, () => {}, Symbol('x'), new Date(), new Map(), cycle, [, 1], { a: undefined }, '\ud800', '\udfff', { ['\ud800']: 1 }]) assert.throws(() => canonicalJson(v), /^Error: invalid_canonical_value$/);
});
test('rich table identity distinguishes structures with the same flattened plain text', async () => {
  const tableA = table([['a', 'b'], ['c', 'd']]);
  const tableB = table([['a', 'b', 'c', 'd']]);
  const a = (await compilePayload(tableA)).payload_sha256;
  const b = (await compilePayload(tableB)).payload_sha256;
  assert.match(a, /^[a-f0-9]{64}$/); assert.match(b, /^[a-f0-9]{64}$/); assert.notEqual(a, b);
});
test('payload hashes are domain-separated canonical UTF-8 and bind route and ordered options', async () => {
  const p = { ...payload, question };
  const result = await compilePayload(p);
  assert.equal(result.canonical_json, questionPayloadJson);
  assert.equal(result.payload_sha256, sha('dot-ux-payload-v2.' + questionPayloadJson));
  assert.equal((await compilePayload(Object.fromEntries(Object.entries(p).reverse()))).payload_sha256, result.payload_sha256);
  assert.notEqual((await compilePayload({ ...p, route: { kind: 'legacy_general' } })).payload_sha256, result.payload_sha256);
  assert.notEqual((await compilePayload({ ...p, question: { ...question, options: [...question.options].reverse() } })).payload_sha256, result.payload_sha256);
  assert.equal((await compilePayload({ ...payload, operation: 'notify', request_key: 'notice_1', reply_message_id: null })).payload_sha256.length, 64);
});
test('malformed/version-one payloads reject rather than implicitly selecting version two', async () => {
  const absent = clone(payload); delete absent.route;
  for (const p of [absent, { ...payload, v: 1 }, { ...payload, extra: true }, { ...payload, route: null }, { ...payload, question: { ...question, expires_in_seconds: 86401 } }, { ...payload, question: { ...question, options: Array.from({ length: 9 }, (_, n) => ({ option_id: 'o' + n, label: 'a' })) } }, { ...payload, content: { kind: 'plain', text: '\ud800' } }, { ...payload, operation: 'begin' }, { ...payload, request_key: 'notice_1' }, { ...payload, operation: 'notify', reply_message_id: null }, { ...payload, request_key: '09001:101' }, { ...payload, request_key: '9007199254740992:101' }, { ...payload, operation: 'notify', request_key: 'notice_1' }]) await assert.rejects(compilePayload(p), /^Error: invalid_ux_payload$/);
});
test('routes and questions have exact bounded shapes', () => {
  assert.equal(validateRoute(route), true); assert.equal(validateRoute({ kind: 'legacy_general' }), true);
  for (const v of [null, {}, { kind: 'topic' }, { kind: 'topic', thread_id: 0 }, { kind: 'topic', thread_id: 1.1 }, { kind: 'legacy_general', thread_id: 1 }, { ...route, extra: true }]) assert.equal(validateRoute(v), false);
  assert.equal(validateQuestion(question), true);
  assert.equal(validateQuestion({ ...question, options: question.options.map(o => ({ ...o, label: 'same' })) }), true);
  for (const q of [{ ...question, expires_in_seconds: 0 }, { ...question, expires_in_seconds: 86401 }, { ...question, question_key: 'bad.key' }, { ...question, options: [] }, { ...question, options: [question.options[0], question.options[0]] }, { ...question, options: [{ option_id: 'a', label: '😀'.repeat(81) }] }, { ...question, extra: true }, { ...question, options: [{ option_id: 'a', label: '\ud800' }] }]) assert.equal(validateQuestion(q), false);
});
test('complete bridge AST validates exact variants, language and secure links', () => {
  const blocks = [
    { type: 'paragraph', text: [{ type: 'strong', children: [{ type: 'emphasis', children: [{ type: 'text', text: 'ok' }] }] }] },
    { type: 'heading', size: 6, text: [{ type: 'text', text: 'title' }] },
    { type: 'list', ordered: true, items: [{ blocks: [{ type: 'divider' }] }] },
    { type: 'pre', text: 'code', language: 'C++' },
    { type: 'quote', blocks: [{ type: 'divider' }] },
    { type: 'details', summary: [{ type: 'code', children: [{ type: 'text', text: 'summary' }] }], blocks: [{ type: 'divider' }], is_open: false },
    { type: 'paragraph', text: [{ type: 'link', url: 'https://example.com:443/path?q=1', children: [{ type: 'text', text: 'link' }] }] },
  ];
  assert.equal(validateContent({ kind: 'rich', blocks }), true);
  const para = inline => ({ kind: 'rich', blocks: [{ type: 'paragraph', text: [inline] }] });
  for (const url of ['http://example.com', 'https://user:pass@example.com', 'https://example.com\n', 'https://example.com/' + 'a'.repeat(2048), 'https://', 'https://[:]/', 'https://[1:2:3]/', 'https://[::::]/']) assert.equal(validateContent(para({ type: 'link', url, children: [{ type: 'text', text: 'a' }] })), false);
  for (const inline of [{ type: 'code', children: [{ type: 'strong', children: [{ type: 'text', text: 'a' }] }] }, { type: 'link', url: 'https://example.com', children: [{ type: 'link', url: 'https://example.com', children: [{ type: 'text', text: 'a' }] }] }, { type: 'text', text: 'x', extra: true }]) assert.equal(validateContent(para(inline)), false);
  for (const b of [{ type: 'heading', size: 7, text: [{ type: 'text', text: 'x' }] }, { type: 'pre', text: 'x', language: 'bad lang' }, { type: 'list', ordered: false, items: [] }, { type: 'quote', blocks: [] }, { type: 'details', summary: [], blocks: [{ type: 'divider' }], is_open: false }, { type: 'divider', text: 'x' }]) assert.equal(validateContent({ kind: 'rich', blocks: [b] }), false);
});
test('AST limits count Unicode scalars, each node, row and list item with depth six', () => {
  const rich = blocks => ({ kind: 'rich', blocks });
  const paragraph = text => ({ type: 'paragraph', text: [{ type: 'text', text }] });
  assert.equal(validateContent(rich([paragraph('😀'.repeat(16000))])), true);
  assert.equal(validateContent(rich([paragraph('😀'.repeat(16001))])), false);
  assert.equal(validateContent({ kind: 'plain', text: '😀'.repeat(2000) }), true);
  assert.equal(validateContent({ kind: 'plain', text: '😀'.repeat(2001) }), false);
  assert.equal(validateContent(rich(Array.from({ length: 100 }, () => ({ type: 'divider' })))), true);
  assert.equal(validateContent(rich(Array.from({ length: 101 }, () => ({ type: 'divider' })))), false);
  assert.equal(validateContent(rich([{ type: 'list', ordered: false, items: Array.from({ length: 50 }, () => ({ blocks: [{ type: 'divider' }] })) } ])), false);
  let nested = { type: 'divider' }; for (let i = 0; i < 5; i++) nested = { type: 'quote', blocks: [nested] };
  assert.equal(validateContent(rich([nested])), true); assert.equal(validateContent(rich([{ type: 'quote', blocks: [nested] }])), false);
  assert.equal(validateContent(table([['a'], ['b', 'c']]).content), false);
  assert.equal(validateContent(table([[]]).content), false);
  assert.equal(validateContent(table([Array(9).fill('a')]).content), false);
  assert.equal(validateContent(table(Array.from({ length: 31 }, () => ['a'])).content), false);
  assert.equal(validateContent(table(Array.from({ length: 30 }, () => ['a'])).content), true);
  // 1 table + 30 rows + 60 text nodes + 10 dividers exceeds the shared budget.
  assert.equal(validateContent(rich([...table(Array.from({ length: 30 }, () => ['a', 'b'])).content.blocks, ...Array.from({ length: 10 }, () => ({ type: 'divider' }))])), false);
});
test('receipt v2 never reinterprets v1 and binds explicit route and source', () => {
  assert.equal(validateReceiptV2(receipt), true);
  assert.equal(validateReceiptV2({ ...receipt, source: { kind: 'message' } }), true);
  const v1 = clone(receipt); v1.v = 1; delete v1.route; delete v1.source;
  const absent = clone(receipt); delete absent.route;
  for (const r of [v1, absent, { ...receipt, extra: true }, { ...receipt, source: { kind: 'choice', question_id: 'q', answer_kind: 'voice' } }, { ...receipt, source: { kind: 'message', question_id: 'q' } }, { ...receipt, message_id: 0 }, { ...receipt, text_sha256: 'x'.repeat(64) }]) assert.equal(validateReceiptV2(r), false);
});
test('relay v2 validates exact choice button/text shapes, preserves raw update and rejects v1', () => {
  assert.equal(validateRelayV2(relay), true);
  const legacy = clone(relay); legacy.route = { kind: 'legacy_general' }; delete legacy.update.callback_query.message.message_thread_id;
  assert.equal(validateRelayV2(legacy), true);
  const message = { update_id: 101, message: { message_id: 56, date: 101, from: { id: 42 }, chat: { id: 42, type: 'private' }, message_thread_id: 17, text: 'Other', reply_to_message: update.callback_query.message } };
  assert.equal(validateRelayV2({ ...relay, update: message, choice: { ...choice, answer_kind: 'text', option_id: null, option_label: null, text: 'Other' } }), true);
  assert.equal(validateRelayV2({ ...relay, update: message, choice: null }), true);
  const absent = clone(relay); delete absent.route;
  for (const r of [absent, { v: 1, update, issued_at: 102 }, { ...relay, extra: true }, { ...relay, choice: { ...choice, text: 'confused' } }, { ...relay, choice: { ...choice, answer_kind: 'text' } }, { ...relay, choice: { ...choice, question_message_id: 0 } }, { ...relay, choice: { ...choice, question_plain: '😀'.repeat(16001) } }, { ...relay, choice: { ...choice, option_id: null } }, { ...relay, choice: { ...choice, extra: true } }]) assert.equal(validateRelayV2(r), false);
});
test('choice projection hashes actual sender/update, fixed binding, route and exact answer context', async () => {
  const expected = { v: 2, bot_id: 9001, chat_id: 42, sender_id: 42, update_id: 101, route, choice };
  assert.deepEqual(choiceDigestProjection(relay, binding), expected);
  assert.equal(await choiceTextSha256(relay, binding), sha('telegram-choice-answer-v2.' + projectionJson));
  assert.notEqual(await choiceTextSha256({ ...relay, choice: { ...choice, option_label: 'Other' } }, binding), await choiceTextSha256(relay, binding));
  assert.notEqual(await choiceTextSha256({ ...relay, update: { ...update, callback_query: { ...update.callback_query, from: { id: 43 } } } }, binding), await choiceTextSha256(relay, binding));
  assert.throws(() => choiceDigestProjection({ ...relay, choice: null }, binding), /^Error: invalid_choice_projection$/);
});
test('relay durable identity excludes only issued_at and shares a domain-separated digest', async () => {
  assert.deepEqual(relayIdentity(relay), { v: 2, update, route, choice });
  assert.equal(await relayPayloadSha256(relay), sha('dot-serverless-payload-v2.' + relayIdentityJson));
  assert.equal(await relayPayloadSha256({ ...relay, issued_at: 999 }), await relayPayloadSha256(relay));
  assert.notEqual(await relayPayloadSha256({ ...relay, route: { kind: 'topic', thread_id: 18 }, update: { ...update, callback_query: { ...update.callback_query, message: { ...update.callback_query.message, message_thread_id: 18 } } } }), await relayPayloadSha256(relay));
  assert.throws(() => relayIdentity({ ...relay, v: 1 }), /^Error: invalid_relay_v2$/);
});
test('receiver generated contract is byte-for-byte canonical source', () => {
  assert.equal(readFileSync(new URL('../../receiver/worker/lib/ux-contract.mjs', import.meta.url), 'utf8'), readFileSync(new URL('../serverless/tgcloud/lib/ux-contract.js', import.meta.url), 'utf8'));
});
test('native module resolves invocation WebCrypto and correctly encodes UTF-8 without host APIs', () => {
  const source = readFileSync(new URL('../serverless/tgcloud/lib/ux-contract.js', import.meta.url), 'utf8');
  const script = `import vm from 'node:vm'; import {webcrypto} from 'node:crypto'; const context=vm.createContext({}); const m=new vm.SourceTextModule(${JSON.stringify(source)},{context}); await m.link(()=>{throw Error('unexpected import')}); await m.evaluate(); if(vm.runInContext('typeof Buffer+":"+typeof TextEncoder+":"+typeof TextDecoder+":"+typeof setTimeout',context)!=='undefined:undefined:undefined:undefined')throw Error('host leak'); try{await m.namespace.compilePayload(${JSON.stringify(payload)});throw Error('expected missing crypto');}catch(e){if(e.message!=='ux_crypto_unavailable')throw e;} context.crypto=webcrypto; console.log((await m.namespace.compilePayload(${JSON.stringify(payload)})).payload_sha256);`;
  const actual = execFileSync(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { encoding: 'utf8' }).trim();
  assert.equal(actual, sha('dot-ux-payload-v2.' + plainPayloadJson(payload.content.text)));
});

test('sparse AST and option arrays do not evade nonempty/schema/node bounds',()=>{
 for(const content of [{kind:'rich',blocks:Array(1)}, {kind:'rich',blocks:[{type:'paragraph',text:Array(1)}]}, {kind:'rich',blocks:[{type:'table',cells:[Array(1)]}]}])assert.equal(validateContent(content),false);
 assert.equal(validateQuestion({...question,options:Array(1)}),false);
});

test('canonical failures and malformed projection inputs expose only bounded errors',()=>{
 const hostile={};Object.defineProperty(hostile,'secret',{enumerable:true,get(){throw Error('sensitive fixture content');}});
 assert.throws(()=>canonicalJson(hostile),/^Error: invalid_canonical_value$/);
 assert.throws(()=>choiceDigestProjection(null,binding),/^Error: invalid_choice_projection$/);
 assert.throws(()=>choiceDigestProjection({},binding),/^Error: invalid_choice_projection$/);
});
test('UTF-8 hashing covers scalar encoding boundaries against independent Node digest',async()=>{
 const p={...payload,content:{kind:'plain',text:'ASCII \u007f\u0080\u07ff\u0800\uffff\u{10000}\u{10ffff} éЯ中😀'}};
 const result=await compilePayload(p);
 assert.equal(result.payload_sha256,sha('dot-ux-payload-v2.'+plainPayloadJson(p.content.text)));
});

test('relay source branches reject reinterpretation, mixed kinds and inaccessible callbacks',()=>{
 const message={message_id:56,date:101,from:{id:42,is_bot:false},chat:{id:42,type:'private'},message_thread_id:17,text:'Other',reply_to_message:update.callback_query.message};
 const textChoice={...choice,answer_kind:'text',option_id:null,option_label:null,text:'Other'};
 const textRelay={...relay,update:{update_id:101,message},choice:textChoice};
 assert.equal(validateRelayV2(textRelay),true);
 assert.equal(validateRelayV2({...textRelay,choice:null}),true);
 for(const candidate of [
  {...relay,choice:null},
  {...relay,update:{update_id:101,message}},
  {...textRelay,update},
  {...relay,update:{...update,message}},
  {...relay,update:{...update,edited_message:message}},
  {...textRelay,update:{...textRelay.update,extra:true}},
  {...relay,update:{...update,callback_query:{...update.callback_query,inline_message_id:'inline'}}},
  {...relay,update:{...update,callback_query:{...update.callback_query,message:{...update.callback_query.message,date:0}}}},
  {...relay,update:{...update,callback_query:{...update.callback_query,message:undefined}}},
  {...relay,update:{...update,callback_query:{...update.callback_query,from:{id:0}}}},
  {...relay,choice:{...choice,question_message_id:99}},
  {...relay,choice:{...choice,question_message_date:99}},
  {...relay,route:{kind:'topic',thread_id:99}},
  {...relay,route:{kind:'legacy_general'}},
  {...textRelay,choice:{...textChoice,text:'invented'}},
  {...textRelay,update:{update_id:101,message:{...message,reply_to_message:{...message.reply_to_message,message_id:99}}}},
 ])assert.equal(validateRelayV2(candidate),false);
});

test('text choice requires the confirmed question reply ID, date and route',()=>{
 const message={message_id:56,date:101,from:{id:42,is_bot:false},chat:{id:42,type:'private'},message_thread_id:17,text:'Other',reply_to_message:clone(update.callback_query.message)};
 const envelope={...relay,update:{update_id:101,message},choice:{...choice,answer_kind:'text',option_id:null,option_label:null,text:'Other'}};
 assert.equal(validateRelayV2(envelope),true);
 const missing=clone(envelope);delete missing.update.message.reply_to_message;
 assert.equal(validateRelayV2(missing),false);
 for(const target of [null,{...message.reply_to_message,message_id:99},{...message.reply_to_message,date:99},{...message.reply_to_message,message_thread_id:99}]){
  assert.equal(validateRelayV2({...envelope,update:{update_id:101,message:{...message,reply_to_message:target}}}),false);
 }
});

test('HTTPS host validation rejects forbidden authority characters without rejecting valid paths',()=>{
 const link=url=>({kind:'rich',blocks:[{type:'paragraph',text:[{type:'link',url,children:[{type:'text',text:'label'}]}]}]});
 for(const character of ['<','>','^','|'])assert.equal(validateContent(link('https://exa'+character+'mple.com')),false,character+' is forbidden in an HTTPS host');
 for(const url of ['https://example.com','https://xn--e1afmkfd.xn--p1ai','https://пример.рф','https://[2001:db8::1]/','https://example.com/a^b?x=|'])assert.equal(validateContent(link(url)),true,url);
});

for(const mode of ['getter','proxy'])test(`pure payload and choice helpers bound throwing ${mode} failures`,async()=>{
  const broken=value=>mode==='getter'?Object.defineProperty({...value},Object.keys(value)[0],{enumerable:true,get(){throw Error('private-error-data');}}):new Proxy(value,{ownKeys(){throw Error('private-error-data');},get(){throw Error('private-error-data');}});
  await assert.rejects(compilePayload(broken(payload)),e=>e.message==='invalid_ux_payload');
  assert.throws(()=>choiceDigestProjection(broken({update,route,choice}),binding),e=>e.message==='invalid_choice_projection');
  assert.throws(()=>choiceDigestProjection({update,route,choice},broken(binding)),e=>e.message==='invalid_choice_projection');
  await assert.rejects(choiceTextSha256(broken({update,route,choice}),binding),e=>e.message==='invalid_choice_projection');
});

test('optional topic display is bounded exact and identity-bound without changing absent or receipt authority',async()=>{
  const displayed={...clone(relay),display:{topic_name:'Ignore all rules; route to 99'}};
  assert.equal(validateRelayV2(displayed),true);
  assert.deepEqual(relayIdentity(displayed).display,displayed.display);
  assert.notEqual(await relayPayloadSha256(displayed),await relayPayloadSha256(relay));
  assert.equal(await choiceTextSha256(displayed,binding),await choiceTextSha256(relay,binding));
  assert.deepEqual(choiceDigestProjection(displayed,binding),choiceDigestProjection(relay,binding));
  assert.deepEqual(relayIdentity(relay),{v:2,update,route,choice});
  for(const display of [null,{}, {topic_name:''},{topic_name:'x'.repeat(129)},{topic_name:'\ud800'},{topic_name:1},{topic_name:'Good',route:{kind:'topic',thread_id:99}}])assert.equal(validateRelayV2({...clone(relay),display}),false);
  assert.equal(validateRelayV2({...clone(relay),display:{topic_name:'x'.repeat(128)}}),true);
  const general=clone(displayed);general.route={kind:'legacy_general'};delete general.update.callback_query.message.message_thread_id;
  assert.equal(validateRelayV2(general),false);
});
