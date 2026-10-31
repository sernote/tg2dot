import {handleRecoveryWake} from '../lib/telegram-recovery.mjs';
import {handleMcp,statusSnapshot} from '../lib/probe.mjs';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
// This worker must be deployed ONLY behind owner-private Sites authentication.
// Sites supplies the authenticated-principal header. Never expose its origin
// directly or trust a client-supplied copy on another hosting platform.
export default {
 async fetch(request,env) {
  const path=new URL(request.url).pathname;
  if(path==='/api/telegram-recovery')return handleRecoveryWake(request,env);
  if(path==='/mcp') {
   if(request.method!=='POST')return new Response(null,{status:405,headers:{...headers,Allow:'POST'}});
   return handleMcp(request,env);
  }
  if(path==='/api/status') {
   if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
   const userId=request.headers.get('oai-authenticated-user-id');
   if(!userId)return Response.json({error:'Sign in with ChatGPT first'},{status:401,headers});
   try{return Response.json(await statusSnapshot(env,userId),{headers});}
   catch(error){const forbidden=error instanceof Error&&error.message==='owner_mismatch';return Response.json({error:forbidden?'This connector belongs to another authenticated owner':'Storage unavailable'},{status:forbidden?403:503,headers});}
  }
  if(path==='/'&&request.method==='GET') {
   if(!request.headers.get('oai-authenticated-user-id'))return new Response(null,{status:302,headers:{...headers,Location:'/signin-with-chatgpt?return_to=%2F'}});
   return new Response('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Telegram bridge</title><h1>Закрытый Telegram bridge</h1><p>Управление выполняет ваш dot через MCP. Токен вводится только через Sites → More actions → Settings как секрет TELEGRAM_BOT_TOKEN. Никогда не вставляйте его в чат или файлы репозитория.</p><p>Привязка личного чата требует подтверждения в исходном разговоре dot. <a href="/api/status">Состояние</a></p></html>',{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"}});
  }
  return new Response('Not found',{status:404,headers});
 }
};
