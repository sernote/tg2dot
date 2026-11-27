import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { preparePngReply, confirmPngReply } from './png-reply-contract.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZxkAAAAASUVORK5CYII=', 'base64');
const hash = b => createHash('sha256').update(b).digest('hex');
const proof = {v:2, bot_id:7, chat_id:42, sender_id:42, message_id:51, route:{kind:'topic',thread_id:48}, source:{kind:'message'}};
const bound = {bot_id:7, chat_id:42, sender_id:42};
const asset = {bytes:png, size_bytes:png.length, sha256:hash(png)};
class InputFile { constructor(bytes,name,o){Object.assign(this,{bytes,name,type:o.type});} }
const prepare = (p=proof,a=asset,c='Готово')=>preparePngReply({proof:p,bound,asset:a,caption:c,InputFile});

test('creates private document upload with route and reply derived exclusively from proof',async()=>{
 const {params,identity}=await prepare();
 assert.deepEqual(params.reply_parameters,{message_id:51,allow_sending_without_reply:false});
 assert.equal(params.chat_id,42); assert.equal(params.message_thread_id,48);
 assert.equal(params.document.name,'illustration.png'); assert.equal(params.document.type,'image/png');
 assert.deepEqual(Buffer.from(params.document.bytes),png);
 assert.equal(identity.sha256,asset.sha256); assert.equal(identity.caption,'Готово');
});
test('fails closed for non-message, wrong owner, or absent topic',async()=>{
 for(const p of [{...proof,source:{kind:'choice'}},{...proof,sender_id:43},{...proof,chat_id:43},{...proof,route:{kind:'general'}},{...proof,route:{kind:'topic',thread_id:0}}]){
  await assert.rejects(prepare(p),{message:'png_reply_route_invalid'});
 }
});
test('rejects hash, size, type and bounds before preparing an upload',async()=>{
 const forged=Buffer.from(png); forged[0]=0;
 const oversized=Buffer.alloc(4*1024*1024+1);
 for(const a of [{...asset,sha256:'0'.repeat(64)},{...asset,size_bytes:asset.size_bytes+1},
 {bytes:forged,sha256:hash(forged),size_bytes:forged.length},
 {bytes:oversized,sha256:hash(oversized),size_bytes:oversized.length},
 {...asset,url:'https://example.com/image.png'}]){
  await assert.rejects(prepare(proof,a),{message:'png_reply_asset_invalid'});
 }
 await assert.rejects(prepare(proof,asset,'x'.repeat(1025)),{message:'png_reply_caption_invalid'});
});
test('success requires matching private chat, topic, original reply, caption and exact document metadata',async()=>{
 const {params,identity}=await prepare();
 const result={message_id:100,chat:{id:42,type:'private'},message_thread_id:48,reply_to_message:{message_id:51},caption:'Готово',
 document:{mime_type:'image/png',file_size:png.length,file_id:'telegram-file',file_name:'illustration.png'}};
 assert.equal(confirmPngReply(result,params,identity),100);
 for(const update of [{chat:{id:43,type:'private'}},{chat:{id:42,type:'group'}},{message_thread_id:49},{reply_to_message:{message_id:52}},
 {caption:'другой'}, {document:{...result.document,file_size:10}}, {document:undefined},{message_id:0}]){
  assert.equal(confirmPngReply({...result,...update},params,identity),null);
 }
});
