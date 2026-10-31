/** Response compatibility only: does not tighten request admission or enable events. */
export const MODERN_PROTOCOL='2026-07-28';
const eventMethods=new Set(['events/list','events/subscribe','events/unsubscribe']);
const diagnosticMethods=new Set(['initialize','notifications/initialized','ping','server/discover','tools/list','tools/call',...eventMethods]);
const catalogs=new Set(['server/discover','tools/list','events/list']);

export function usesModernResponse(request,body){
 if(body.method==='initialize')return false;
 return body.method==='server/discover'||eventMethods.has(body.method)||request.headers.get('mcp-protocol-version')===MODERN_PROTOCOL||body.params?._meta?.['io.modelcontextprotocol/protocolVersion']===MODERN_PROTOCOL;
}
export function responseResult(method,value,modern){
 if(!modern)return value;
 return {...value,resultType:'complete',...(catalogs.has(method)?{ttlMs:0,cacheScope:'private'}:{})};
}
export function recordMethod(method,sink){
 if(!diagnosticMethods.has(method)||typeof sink!=='function')return;
 // Only exact fixed method names can reach the production logger.
 try{sink(method);}catch{/* Diagnostics must never alter a tool result. */}
}
