// Offline proof of the upload boundary. This module does not authenticate,
// reserve, send, deploy, fetch files, or accept public URLs.
const keys=(value,names)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
const positive=n=>Number.isSafeInteger(n)&&n>0;
const invalid=code=>{throw new Error(code);};
const max=4*1024*1024;
const pngStart=[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82];
const pngEnd=[0,0,0,0,73,69,78,68,174,66,96,130];
const validCaption=x=>typeof x==='string'&&x.length<=1024&&!x.includes('\0')&&x.isWellFormed();
const same=(x,p)=>p.every((v,i)=>x[i]===v);

/** Only call with the full already verified receipt/proof, owner binding, and
 * registry-validated open private topic supplied by the trusted bridge.
 * Asset bytes should come from a private verified file materialization.
 */
export async function preparePngReply({proof,bound,asset,caption='',InputFile,subtle=globalThis.crypto?.subtle}){
 if(proof?.v!==2||proof?.source?.kind!=='message'||proof?.route?.kind!=='topic'||
 ![proof.bot_id,proof.chat_id,proof.sender_id,proof.message_id,proof.route.thread_id].every(positive)||
 !bound||proof.bot_id!==bound.bot_id||proof.chat_id!==bound.chat_id||proof.sender_id!==bound.sender_id||proof.chat_id!==proof.sender_id){
  invalid('png_reply_route_invalid');
 }
 if(!validCaption(caption))invalid('png_reply_caption_invalid');
 if(!keys(asset,['bytes','size_bytes','sha256'])||!(asset.bytes instanceof Uint8Array)||
 asset.size_bytes!==asset.bytes.byteLength||asset.size_bytes<45||asset.size_bytes>max||
 typeof asset.sha256!=='string'||!/^[0-9a-f]{64}$/.test(asset.sha256))invalid('png_reply_asset_invalid');
 // Copy once before asynchronous hashing to freeze the validated bytes.
 const bytes=Uint8Array.from(asset.bytes);
 if(!same(bytes,pngStart)||!same(bytes.subarray(bytes.length-pngEnd.length),pngEnd))invalid('png_reply_asset_invalid');
 const header=new DataView(bytes.buffer);
 if([header.getUint32(16),header.getUint32(20)].some(n=>n<1||n>4096))invalid('png_reply_asset_invalid');
 if(typeof InputFile!=='function'||!subtle)invalid('png_reply_upload_unavailable');
 const digest=Array.from(new Uint8Array(await subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(digest!==asset.sha256)invalid('png_reply_asset_invalid');
 const identity=Object.freeze({sha256:digest,size_bytes:bytes.length,caption,filename:'illustration.png'});
 const params=Object.freeze({chat_id:proof.chat_id,message_thread_id:proof.route.thread_id,
 reply_parameters:Object.freeze({message_id:proof.message_id,allow_sending_without_reply:false}),
 ...(caption?{caption}:{}),document:new InputFile(bytes,identity.filename,{type:'image/png'})});
 return {params,identity};
}

/** Null means unconfirmed, not safe to retry. The existing bridge must own
 * atomic receipt fencing and persist the Telegram outcome around sendDocument.
 */
export function confirmPngReply(result,params,identity){
 if(!positive(result?.message_id)||result.chat?.type!=='private'||result.chat.id!==params.chat_id||
 result.message_thread_id!==params.message_thread_id||result.reply_to_message?.message_id!==params.reply_parameters.message_id||
 (result.caption??'')!==identity.caption)return null;
 const d=result.document;
 return typeof d?.file_id==='string'&&d.file_id.length>0&&d.mime_type==='image/png'&&
 d.file_name===identity.filename&&d.file_size===identity.size_bytes?result.message_id:null;
}
