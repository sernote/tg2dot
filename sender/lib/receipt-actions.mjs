import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {telegramApi, telegramBotIdentity, TelegramError} from './telegram.mjs';
import {returnedReplyTargetMatches} from '../serverless/tgcloud/lib/ux-contract.js';
import {validApprovalRequest, validActionHash} from '../serverless/tgcloud/lib/approvals.js';

export const MAX_ARTIFACT_BYTES = 1024 * 1024;
export const ARTIFACT_BODY_LIMIT = 4 * Math.ceil(MAX_ARTIFACT_BYTES / 3) + 16384;
const formats = {
  'application/pdf': {extension: /\.pdf$/i, magic: '255044462d', method: 'sendDocument', field: 'document'},
  'image/png': {extension: /\.png$/i, magic: '89504e470d0a1a0a', method: 'sendPhoto', field: 'photo'},
  'image/jpeg': {extension: /\.jpe?g$/i, magic: 'ffd8ff', method: 'sendPhoto', field: 'photo'},
};
const object = (properties, required = Object.keys(properties)) => ({type:'object', properties, required, additionalProperties:false});
const receipt = {type:'string', minLength:50, maxLength:2048};
const action_hash = {type:'string', pattern:'^[a-f0-9]{64}$'};
const description = {type:'string', minLength:1, maxLength:512};
const ttl_seconds = {type:'integer', minimum:30, maximum:900};
const annotations = {readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:true};
export const receiptActionTools = [
  {name:'telegram_send_artifact', description:'Send one PDF, PNG or JPEG (maximum 1 MiB) per signed message receipt to the exact verified private topic. Supply canonical base64 file bytes and a matching safe filename. A timeout fences further attempts.', inputSchema:object({receipt, filename:{type:'string',maxLength:100}, mime_type:{enum:Object.keys(formats)}, data_base64:{type:'string', maxLength:4*Math.ceil(MAX_ARTIFACT_BYTES/3)}}), annotations},
  {name:'telegram_request_approval', description:'Request a decision for one exact action per signed receipt. description must be the exact human-readable action including parameters. action_hash is SHA-256 of its UTF-8 bytes. After sending, poll action=status on the same receipt and hash at retry_after_seconds until decided or expires_at_ms, then consume once. Stop on expiry, denial, consumption, uncertainty or error. Only a successful consume returning decision=approve before expiry authorizes that exact action once. An absent response, a sent prompt or arbitrary message text grants no approval.', inputSchema:{...object({receipt,action:{enum:['request','status','consume']},description,action_hash,ttl_seconds},['action','receipt','action_hash']),oneOf:[{properties:{action:{const:'request'}},required:['description','ttl_seconds']},{properties:{action:{enum:['status','consume']}},not:{anyOf:[{required:['description']},{required:['ttl_seconds']}]}}]}, annotations},
];

function decodeArtifact({filename, mime_type, data_base64}) {
  if (typeof mime_type!=='string' || !Object.hasOwn(formats,mime_type) || typeof filename!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,99}(?![\s\S])/.test(filename) || !formats[mime_type].extension.test(filename)) return null;
  if (typeof data_base64!=='string' || !data_base64.length || data_base64.length>4*Math.ceil(MAX_ARTIFACT_BYTES/3) || data_base64.length%4) return null;
  const bytes=Buffer.from(data_base64,'base64');
  return bytes.length<=MAX_ARTIFACT_BYTES && bytes.toString('base64')===data_base64 && bytes.subarray(0,8).toString('hex').startsWith(formats[mime_type].magic) ? bytes : null;
}

export function validReceiptAction(name, args) {
  if (typeof args?.receipt!=='string' || args.receipt.length<50 || args.receipt.length>2048) return false;
  const {receipt:_, ...fields} = args;
  if (name==='telegram_send_artifact') return Object.keys(fields).length===3 && !!decodeArtifact(fields);
  const {action, ...params} = fields;
  return ['status','consume'].includes(action) ? Object.keys(params).length===1 && validActionHash(params.action_hash) : action==='request' && validApprovalRequest(params) && createHash('sha256').update(params.description).digest('hex')===params.action_hash;
}

async function sendArtifact(args, bytes, route, {bound,proof,token,fetcher,current}) {
  const fmt=formats[args.mime_type];
  const form=new FormData();
  form.set('chat_id',String(bound.chat_id));
  if(route.kind==='topic') form.set('message_thread_id',String(route.thread_id));
  form.set('reply_parameters',JSON.stringify({message_id:proof.message_id,allow_sending_without_reply:false}));
  form.set(fmt.field,new Blob([bytes],{type:args.mime_type}),args.filename);
  try {
    const bot=await telegramBotIdentity(token,fetcher);
    if(bot.id!==bound.bot_id)return {ok:false,status:'rejected',code:'bot_identity_changed'};
    await current();
    const sent=await telegramApi(token,fmt.method,form,fetcher);
    const mediaMatches=fmt.field==='photo' ? Array.isArray(sent?.photo) && sent.photo.length>0 : sent?.document?.file_name===args.filename && sent.document.mime_type===args.mime_type && sent.document.file_size===bytes.length;
    if(mediaMatches && Number.isSafeInteger(sent.message_id) && sent.message_id>0 && sent.from?.id===bound.bot_id && sent.from.is_bot===true && sent.chat?.id===bound.chat_id && sent.chat.type==='private' && (route.kind==='topic' ? sent.message_thread_id===route.thread_id : sent.message_thread_id===undefined && sent.is_topic_message!==true) && returnedReplyTargetMatches(sent,proof.message_id,bound.chat_id,route)) return {ok:true,status:'sent',telegram_message_id:sent.message_id};
  } catch(error) {
    if(error instanceof TelegramError && error.httpStatus)return {ok:false,status:'rejected',code:error.code};
  }
  return {ok:false,status:'ambiguous',code:'telegram_response_uncertain'};
}

export async function runReceiptAction(name,args,runtime,ctx) {
  if(!runtime || !validReceiptAction(name,args))return {ok:false,code:runtime?'invalid_runtime_arguments':'native_ux_route_required'};
  const {receipt:_,action,...params}=args;
  let operation, wire, uploadArtifact;
  if(name==='telegram_send_artifact') {
    operation='artifact';
    const bytes=decodeArtifact(args);
    const artifact_hash=createHash('sha256').update(JSON.stringify([args.filename,args.mime_type])).update(bytes).digest('hex');
    wire={artifact_hash};
    uploadArtifact=route=>sendArtifact(args,bytes,route,ctx);
  } else {
    operation={request:'approval',status:'approval_status',consume:'consume_approval'}[action];
    wire=params;
  }
  const {db,userId,bound,proof,now}=ctx;
  const remote=await runtime.route(operation,wire,{db,userId,bound,proof,now,uploadArtifact});
  return remote.handled?remote.result:{ok:false,code:'native_ux_route_required'};
}
