#!/usr/bin/env node
/** Offline analysis of a strict, content-free projection of existing read timing.
 * No network, credentials, identifiers, persistence or inferred model-start time. */
import {pathToFileURL} from 'node:url';
const fail=()=>{throw Error('invalid_timing_input');};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const fields=['scope','callback_attempt_started_at_ms','callback_response_at_ms','first_callback_accepted_at_ms','read_started_at_ms','read_finished_at_ms'];
export function analyze(input){
 if(!object(input)||Object.keys(input).some(k=>!['telegram_message_date_s','mcp_timing','timing','read_observation','automation_last_run_at_ms','marker_event_match','platform_receiver_clock_bound_ms'].includes(k)))fail();
 const t=input.timing;
 if(!object(t)||Object.keys(t).length!==fields.length||fields.some(k=>!Object.hasOwn(t,k))||t.scope!=='receiver_delivery_and_read_handler')fail();
 if(!['original','repeat','unknown'].includes(input.read_observation))fail();
 for(const k of fields.slice(1))if(!(t[k]===null&&k.startsWith('callback_')||t[k]===null&&k==='first_callback_accepted_at_ms')&&!integer(t[k]))fail();
 const hasMarker=Object.hasOwn(input,'automation_last_run_at_ms');
 if(hasMarker&&(!integer(input.automation_last_run_at_ms)||!['confirmed','unconfirmed'].includes(input.marker_event_match)))fail();
 if(!hasMarker&&Object.hasOwn(input,'marker_event_match'))fail();
 const bound=input.platform_receiver_clock_bound_ms??null;
 if(bound!==null&&(!integer(bound)||bound>86400000))fail();
 const delta=(end,start)=>end===null||start===null?null:end-start;
 const gap=delta(t.read_started_at_ms,t.first_callback_accepted_at_ms);
 const original=input.read_observation==='original'&&gap!==null;
 const result={ok:true,scope:'offline_observed_wall_clock_differences',read_observation:input.read_observation,
  callback_http_observed_ms:delta(t.callback_response_at_ms,t.callback_attempt_started_at_ms),
  read_handler_observed_ms:delta(t.read_finished_at_ms,t.read_started_at_ms),
  acceptance_to_read_observed_ms:gap,original_read_gap_available:original,
  queue_time_measured:false,model_start_measured:false,receiver_wrapper_ingress_measured:false,client_visibility_measured:false,
  receiver_clock_note:'wall_clock_samples_not_a_monotonic_distributed_trace',
  marker_split:{usable:false,reason:!original?'original_read_or_acceptance_unavailable':!hasMarker?'marker_missing':input.marker_event_match!=='confirmed'?'event_association_unconfirmed':'marker_outside_observed_window'}};
 if(Object.hasOwn(input,'telegram_message_date_s')){
  const date=input.telegram_message_date_s;
  if(!integer(date)||!Number.isSafeInteger(date*1000))fail();
  result.message_date_to_callback_start_observed_ms=delta(t.callback_attempt_started_at_ms,date*1000);
  result.message_date_resolution_ms=1000;
  result.pre_callback_components_measured=false;
 }
 if(Object.hasOwn(input,'mcp_timing')){
  const m=input.mcp_timing,keys=['scope','entry_at_ms','entry_to_read_start_ms','outer_owner_lookup_ms','read_handler_call_ms','entry_to_read_return_ms'];
  if(!object(m)||Object.keys(m).length!==keys.length||keys.some(k=>!Object.hasOwn(m,k))||m.scope!=='receiver_mcp_invocation_v1'||keys.slice(1).some(k=>!integer(m[k])))fail();
  if(m.outer_owner_lookup_ms>m.entry_to_read_start_ms||m.entry_to_read_return_ms<m.entry_to_read_start_ms||Math.abs(m.entry_to_read_return_ms-m.entry_to_read_start_ms-m.read_handler_call_ms)>1)fail();
  result.receiver_wrapper_ingress_measured=true;
  result.acceptance_to_mcp_entry_observed_ms=delta(m.entry_at_ms,t.first_callback_accepted_at_ms);
  result.mcp_invocation={scope:m.scope,entry_to_read_start_ms:m.entry_to_read_start_ms,outer_owner_lookup_ms:m.outer_owner_lookup_ms,read_handler_call_ms:m.read_handler_call_ms,entry_to_read_return_ms:m.entry_to_read_return_ms,pre_read_other_ms:m.entry_to_read_start_ms-m.outer_owner_lookup_ms};
 }
 if(original&&hasMarker&&input.marker_event_match==='confirmed'){
  const a=input.automation_last_run_at_ms-t.first_callback_accepted_at_ms,b=t.read_started_at_ms-input.automation_last_run_at_ms;
  if(a>=0&&b>=0)result.marker_split={usable:true,meaning:'last_run_marker_not_model_start',
   acceptance_to_last_run_observed_ms:a,last_run_to_read_observed_ms:b,clock_difference_bound_ms:bound,
   acceptance_to_last_run_interval_ms:bound===null?null:[a-bound,a+bound],
   last_run_to_read_interval_ms:bound===null?null:[b-bound,b+bound]};
 }
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv.length!==2)fail();
  const chunks=[];let size=0;
  for await(const chunk of process.stdin){size+=chunk.length;if(size>8192)fail();chunks.push(chunk);}
  console.log(JSON.stringify(analyze(JSON.parse(Buffer.concat(chunks).toString('utf8')))));
 }catch{console.log(JSON.stringify({ok:false,code:'invalid_timing_input'}));process.exitCode=1;}
}
