// Reference orchestration. Not exported by the live Sender or native project.
import { preparePngReply, confirmPngReply } from './png-reply-contract.mjs';
const max=4*1024*1024;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const rejected=()=>({state:'rejected'});
const uncertain=()=>({state:'uncertain'});

/**
 * Trusted adapters only:
 * verifyRoute authenticates the immutable receipt, fixed owner binding and open topic.
 * materialize reads ONLY the matching private event-scoped asset, bounded before allocation.
 * reserveFinalReply uses the SAME atomic durable slot as text, persists identity before
 * returning an exclusive settle callback, and returns null if already occupied.
 * An uncertain reserve or settle must leave the durable reservation fenced.
 * sendDocument is the fixed, already authenticated Telegram SDK call, not a URL.
 */
export async function deliverPngReply({
 file, caption='', verifyRoute, materialize, reserveFinalReply, sendDocument, InputFile
}){
 let scope,prepared;
 try{
  if(!file||typeof file!=='object'||Object.keys(file).length!==2||
   !Object.hasOwn(file,'size_bytes')||!Object.hasOwn(file,'sha256')||
   !Number.isSafeInteger(file.size_bytes)||file.size_bytes<45||file.size_bytes>max||
   typeof file.sha256!=='string'||!/^[0-9a-f]{64}$/.test(file.sha256)||
   typeof caption!=='string'||caption.length>1024||caption.includes('\0')||!caption.isWellFormed())return rejected();
  const descriptor=Object.freeze({size_bytes:file.size_bytes,sha256:file.sha256});
  const {proof,bound}=await verifyRoute();
  if(proof?.v!==2||proof.source?.kind!=='message'||proof.route?.kind!=='topic')return rejected();
  const {bot_id,chat_id,sender_id,message_id}=proof;
  const thread_id=proof.route.thread_id;
  if(![bot_id,chat_id,sender_id,message_id,thread_id].every(positive)||chat_id!==sender_id||
   bot_id!==bound?.bot_id||chat_id!==bound?.chat_id||sender_id!==bound?.sender_id)return rejected();
  scope=Object.freeze({bot_id,chat_id,sender_id,message_id,thread_id});
  const bytes=await materialize({scope,file:descriptor});
  const proofSnapshot={v:2,bot_id,chat_id,sender_id,message_id,route:{kind:'topic',thread_id},source:{kind:'message'}};
  prepared=await preparePngReply({proof:proofSnapshot,bound:{bot_id,chat_id,sender_id},asset:{...descriptor,bytes},caption,InputFile});
 }catch{return rejected();}
 let settle;
 try{settle=await reserveFinalReply({scope,identity:prepared.identity});}catch{return uncertain();}
 if(settle===null)return {state:'locked'};
 if(typeof settle!=='function')return uncertain();
 let outcome;
 try{
  const result=await sendDocument(prepared.params);
  const message_id=confirmPngReply(result,prepared.params,prepared.identity);
  outcome=message_id===null?uncertain():{state:'sent',message_id};
 }catch{outcome=uncertain();}
 try{await settle(outcome);}catch{return uncertain();}
 return outcome;
}
