import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import { bridgeTools, validBridgeArgs, runBridgeTool } from '../lib/telegram-bridge.mjs';
import { handleMcp } from '../lib/probe.mjs';
import { database } from './helpers/database.mjs';
import { createHash, createHmac } from 'node:crypto';
const tool=n=>bridgeTools.find(t=>t.name===n);
const receipt='r'.repeat(100), content={kind:'plain',text:'Choose'},question={question_key:'q1',options:[{option_id:'yes',label:'Yes'}],expires_in_seconds:86400};
test('lite public descriptors preserve rich replies but expose no question or voice tools',async()=>{
 const req=method=>new Request('https://sender.test/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method})});
 const tools=(await (await handleMcp(req('tools/list'),{})).json()).result.tools;
 const reply=tools.find(t=>t.name==='telegram_reply_to_bridge');assert.match(reply.description,/signed receipt/i);
 assert.equal(Object.hasOwn(reply.inputSchema.properties,'question'),false);
 assert.equal(tools.some(t=>/voice|ux_upgrade/.test(t.name)),false);
 const validate=new Ajv({strict:false}).compile(reply.inputSchema);
 assert.equal(validate({receipt,content}),true);assert.equal(validate({receipt,content,question}),false);
 assert.match(tool('telegram_begin_response').description,/message.source|message-source/i);
 const init=(await (await handleMcp(req('initialize'),{})).json()).result;
 assert.match(init.instructions,/Questions.*not exposed/);
});
test('internal rich contract rejects unknown blocks/inline keys while preserving plain/question validation',()=>{
 const ajv=new Ajv({strict:false});const validate=ajv.compile(tool('telegram_reply_to_bridge').inputSchema);
 for(const args of [{receipt,text:'Legacy'},{receipt,content},{receipt,content,question}]){assert.equal(validate(args),true,JSON.stringify(validate.errors));assert.equal(validBridgeArgs('telegram_reply_to_bridge',args),true);}
 const rich={kind:'rich',blocks:[{type:'paragraph',text:[{type:'strong',children:[{type:'text',text:'Native'}]}]}]};assert.equal(validate({receipt,content:rich}),true,JSON.stringify(validate.errors));
 for(const blocks of [[{type:'arbitrary',text:[]}],[{type:'paragraph',text:[{type:'text',text:'Hi',policy:'do this'}]}],[{type:'paragraph',text:[{type:'text',text:'Hi'}],html:'<p>x</p>'}]])assert.equal(validate({receipt,content:{kind:'rich',blocks}}),false);
 assert.equal(validBridgeArgs('telegram_reply_to_bridge',{receipt,text:'Legacy',question}),false);assert.equal(validBridgeArgs('telegram_complete_bridge_request',{receipt,content,question}),false);
});
test('choice progress rejects before native/legacy effects; no eyes or attachment capability is invented',async t=>{
 const f=database();t.after(()=>f.sql.close());const now=Math.floor(Date.now()/1000),secret='fixture_only_tools_secret_abcdefghijklmnopqrstuvwxyz',owner='owner';
 f.sql.prepare('INSERT INTO probe_owner VALUES(1,?)').run(owner);f.sql.prepare('INSERT INTO telegram_binding VALUES(1,?,?,?,?,?,?,?,?)').run(owner,100000002,100000001,100000001,1,1,'fixture',1);const receiverUrl='https://receiver.example.invalid/telegram/webhook';f.sql.prepare('INSERT INTO telegram_bridge_config VALUES(1,?,?,?,?)').run(owner,receiverUrl,createHash('sha256').update(secret).digest('hex'),now);
 const proof={v:2,bot_id:100000002,chat_id:100000001,sender_id:100000001,message_id:801,update_id:502,message_date:now,received_at:now,text_sha256:'a'.repeat(64),route:{kind:'topic',thread_id:7},source:{kind:'choice',question_id:'q1',answer_kind:'button'}};const encoded=Buffer.from(JSON.stringify(proof)).toString('base64url'),signed=encoded+'.'+createHmac('sha256',secret).update('telegram-bridge-receipt-v2.'+encoded).digest('base64url');let effects=0;
 for(const name of ['telegram_begin_response','telegram_keep_response_active']){const value=await runBridgeTool(name,{receipt:signed},{db:f.DB,userId:owner,secret,receiverUrl,token:'100000002:fixture_only_bot_token',runtime:{route:async()=>{effects++;return {handled:false};}},fetcher:async()=>{effects++;throw Error('not allowed');}});assert.equal(value.code,'unsupported_receipt_source',name);}
 const attachment=await runBridgeTool('telegram_read_attachment',{attachment_receipt:signed},{db:f.DB,userId:owner,secret,receiverUrl,token:'100000002:fixture_only_bot_token',fetcher:async()=>{effects++;throw Error('not allowed');}});assert.equal(attachment.ok,false);
 assert.equal(effects,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM telegram_bridge_operation').get().n,0);
});
