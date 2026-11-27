import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deliverPngReply } from './png-reply-delivery.mjs';

const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZxkAAAAASUVORK5CYII=','base64');
const proof={v:2,bot_id:7,chat_id:42,sender_id:42,message_id:51,route:{kind:'topic',thread_id:48},source:{kind:'message'}};
const bound={bot_id:7,chat_id:42,sender_id:42};
const file={size_bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
const scope={bot_id:7,chat_id:42,sender_id:42,message_id:51,thread_id:48};
class InputFile{constructor(bytes,filename,options){Object.assign(this,{bytes,filename,options});}}
const sent={message_id:100,chat:{id:42,type:'private'},message_thread_id:48,reply_to_message:{message_id:51},
 document:{file_name:'illustration.png',file_id:'fixture',mime_type:'image/png',file_size:bytes.length}};
function fixture({reply=async()=>sent,occupied=false,settle=async()=>{},asset=bytes}={}){
 const calls=[];
 return {calls,input:{file,verifyRoute:async()=>({proof,bound}),InputFile,
  materialize:async args=>{calls.push(['read',args]);return asset;},
  reserveFinalReply:async args=>{
   calls.push(['reserve',args]);
   if(occupied)return null;occupied=true;
   return async outcome=>{calls.push(['settle',outcome]);return settle(outcome);};
  },
  sendDocument:async p=>{calls.push(['send',p]);return reply(p);}
 }};
}

test('private file is bound to receipt scope and delivered once through the shared final reply fence',async()=>{
 const {input,calls}=fixture();
 assert.deepEqual(await deliverPngReply(input),{state:'sent',message_id:100});
 assert.deepEqual(await deliverPngReply(input),{state:'locked'});
 assert.deepEqual(calls[0],['read',{scope,file}]);
 assert.deepEqual(calls[1][1].scope,scope);
 assert.deepEqual(calls[1][1].identity,{...file,caption:'',filename:'illustration.png'});
 const p=calls[2][1];
 assert.equal(p.message_thread_id,48);assert.equal(p.reply_parameters.message_id,51);
 assert.equal(p.reply_parameters.allow_sending_without_reply,false);
 assert.deepEqual(Buffer.from(p.document.bytes),bytes);
 assert.equal(calls.filter(([phase])=>phase==='send').length,1);
});

test('a text reply or other occupied final slot fences the PNG reply',async()=>{
 const {input,calls}=fixture({occupied:true});
 assert.deepEqual(await deliverPngReply(input),{state:'locked'});
 assert.ok(!calls.some(([phase])=>phase==='send'));
});

test('route, metadata and bytes fail before a send or durable reservation',async()=>{
 const a=fixture();a.input.verifyRoute=async()=>({bound,proof:{...proof,source:{kind:'choice'}}});
 assert.deepEqual(await deliverPngReply(a.input),{state:'rejected'});
 assert.deepEqual(a.calls,[]);
 const b=fixture();b.input.file={...file,url:'https://example.com/photo.png'};
 assert.deepEqual(await deliverPngReply(b.input),{state:'rejected'});
 assert.deepEqual(b.calls,[]);
 const c=fixture({asset:Buffer.alloc(bytes.length)});
 assert.deepEqual(await deliverPngReply(c.input),{state:'rejected'});
 assert.deepEqual(c.calls.map(([phase])=>phase),['read']);
});

test('an uncertain Telegram or storage outcome never releases the final slot or retries',async()=>{
 for(const options of [
  {reply:async()=>{throw new Error('network');}},
  {reply:async()=>({...sent,message_thread_id:49})},
  {settle:async()=>{throw new Error('write failed');}}
 ]){
  const {input,calls}=fixture(options);
  assert.deepEqual(await deliverPngReply(input),{state:'uncertain'});
  assert.deepEqual(await deliverPngReply(input),{state:'locked'});
  assert.equal(calls.filter(([phase])=>phase==='send').length,1);
 }
});
