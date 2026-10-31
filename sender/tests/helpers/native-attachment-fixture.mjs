// Local-only evidence fixture. Every outbound call is intercepted; no real token.
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { handleMcp } from '../../lib/probe.mjs';
import { database } from './database.mjs';
const [path, kind = 'document', mime = 'text/plain'] = process.argv.slice(2);
const bytes = readFileSync(path), secret = 'native_fixture_only_0123456789abcdef', at = Math.floor(Date.now()/1000);
const token = '0:' + 'synthetic'.repeat(5), receiverUrl = 'https://receiver.example.com/telegram/webhook';
const f = database();
try {
  f.sql.prepare('INSERT INTO probe_owner VALUES (1,?)').run('fixture-owner');
  f.sql.prepare('INSERT INTO telegram_binding VALUES (1,?,?,?,?,?,?,?,?)').run('fixture-owner',90001,10001,10001,700,500,'90001:500',at);
  f.sql.prepare('INSERT INTO telegram_bridge_config VALUES (1,?,?,?,?)').run('fixture-owner',receiverUrl,createHash('sha256').update(secret).digest('hex'),at);
  const encoded = Buffer.from(JSON.stringify({v:1,bot_id:90001,chat_id:10001,sender_id:10001,message_id:701,update_id:501,received_at:at,attachment:{kind,file_id:'native_fixture_file',file_size:bytes.length,file_name:'fixture',mime_type:mime}})).toString('base64url');
  const proof = encoded+'.'+createHmac('sha256',secret).update('telegram-attachment-receipt-v1.'+encoded).digest('base64url');
  const fetcher = async (url, options) => {
    if (options.redirect !== 'manual') throw Error('redirect protection missing');
    if (url === `https://api.telegram.org/bot${token}/getFile`) return Response.json({ok:true,result:{file_path:'documents/native_fixture',file_size:bytes.length}});
    if (url === `https://api.telegram.org/file/bot${token}/documents/native_fixture`) return new Response(bytes);
    throw Error('unexpected outbound request');
  };
  const response = await handleMcp(new Request('https://fixture.test/mcp',{method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':'fixture-owner'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'telegram_read_attachment',arguments:{attachment_receipt:proof}}})}),{DB:f.DB,TELEGRAM_BOT_TOKEN:token,TELEGRAM_WEBHOOK_SECRET:secret},{bridge:{fetcher,receiverUrl}});
  process.stdout.write(await response.text());
} finally { f.sql.close(); }
