import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {analyze} from '../analyze-pre-read-timing.mjs';
const base=1700000000000;
const sample=()=>({read_observation:'original',timing:{scope:'receiver_delivery_and_read_handler',callback_attempt_started_at_ms:base,callback_response_at_ms:base+852,first_callback_accepted_at_ms:base+852,read_started_at_ms:base+852+12438,read_finished_at_ms:base+852+12438+228},automation_last_run_at_ms:base+852+6663,marker_event_match:'confirmed'});
test('available Receiver timing and last-run marker produce observed gaps, not queue attribution',()=>{
 const result=analyze(sample());
 assert.equal(result.callback_http_observed_ms,852);assert.equal(result.read_handler_observed_ms,228);
 assert.equal(result.acceptance_to_read_observed_ms,12438);
 assert.equal(result.marker_split.acceptance_to_last_run_observed_ms,6663);
 assert.equal(result.marker_split.last_run_to_read_observed_ms,5775);
 assert.equal(result.marker_split.clock_difference_bound_ms,null);
 assert.equal(result.model_start_measured,false);assert.equal(result.queue_time_measured,false);
 assert.equal(JSON.stringify(result).includes(String(base)),false);
});
test('repeat/unknown reads cannot describe original first-read delay',()=>{
 for(const read_observation of ['repeat','unknown']){
  const result=analyze({...sample(),read_observation});
  assert.equal(result.original_read_gap_available,false);assert.equal(result.marker_split.usable,false);
 }
});
test('unmatched markers and missing acceptance remain unavailable',()=>{
 assert.equal(analyze({...sample(),marker_event_match:'unconfirmed'}).marker_split.usable,false);
 const value=sample();value.timing.first_callback_accepted_at_ms=null;
 assert.equal(analyze(value).acceptance_to_read_observed_ms,null);
 assert.equal(analyze(value).marker_split.usable,false);
});
test('explicit cross-clock bound widens both marker intervals; no bound is invented',()=>{
 const result=analyze({...sample(),platform_receiver_clock_bound_ms:100});
 assert.deepEqual(result.marker_split.acceptance_to_last_run_interval_ms,[6563,6763]);
 assert.deepEqual(result.marker_split.last_run_to_read_interval_ms,[5675,5875]);
});
test('clock reversal is reported, not clamped to a fake zero queue',()=>{
 const value=sample();value.timing.read_started_at_ms=base;value.timing.read_finished_at_ms=base+228;
 const result=analyze(value);assert.equal(result.acceptance_to_read_observed_ms,-852);
 assert.equal(result.marker_split.usable,false);
});
test('strict whitelist rejects payloads and malformed times without echoing input',()=>{
 const script=new URL('../analyze-pre-read-timing.mjs',import.meta.url).pathname;
 for(const input of [JSON.stringify({...sample(),receipt:'private-fixture'}),JSON.stringify({...sample(),timing:{...sample().timing,text:'private-fixture'}}),'private-fixture','x'.repeat(8193)]){
  const run=spawnSync(process.execPath,[script],{input,encoding:'utf8'});
  assert.equal(run.status,1);assert.deepEqual(JSON.parse(run.stdout),{ok:false,code:'invalid_timing_input'});
  assert.equal(run.stderr,'');assert.equal(run.stdout.includes('private-fixture'),false);
 }
});
test('CLI accepts only the projected timing input and emits durations',()=>{
 const run=spawnSync(process.execPath,[new URL('../analyze-pre-read-timing.mjs',import.meta.url).pathname],{input:JSON.stringify(sample()),encoding:'utf8'});
 assert.equal(run.status,0);assert.equal(JSON.parse(run.stdout).read_handler_observed_ms,228);
});

test('optional MCP boundary separates observed pre-entry gap from monotonic wrapper costs',()=>{
 const mcp_timing={scope:'receiver_mcp_invocation_v1',entry_at_ms:base+852+12000,entry_to_read_start_ms:438,outer_owner_lookup_ms:400,read_handler_call_ms:228,entry_to_read_return_ms:666};
 const result=analyze({...sample(),mcp_timing});
 assert.equal(result.receiver_wrapper_ingress_measured,true);
 assert.equal(result.acceptance_to_mcp_entry_observed_ms,12000);
 assert.deepEqual(result.mcp_invocation,{scope:'receiver_mcp_invocation_v1',entry_to_read_start_ms:438,outer_owner_lookup_ms:400,read_handler_call_ms:228,entry_to_read_return_ms:666,pre_read_other_ms:38});
 assert.equal(JSON.stringify(result).includes(String(mcp_timing.entry_at_ms)),false);
 for(const extra of [{...mcp_timing,secret:'private'}, {...mcp_timing,outer_owner_lookup_ms:500}, {...mcp_timing,read_handler_call_ms:-1}, {...mcp_timing,entry_to_read_return_ms:1000}])assert.throws(()=>analyze({...sample(),mcp_timing:extra}));
});

test('message-date to callback interval stays separate from accepted-to-read and reports precision',()=>{
 const value={...sample(),telegram_message_date_s:(base-4000)/1000};
 const result=analyze(value);
 assert.equal(result.message_date_to_callback_start_observed_ms,4000);
 assert.equal(result.message_date_resolution_ms,1000);
 assert.equal(result.pre_callback_components_measured,false);
 assert.equal(result.acceptance_to_read_observed_ms,12438);
 value.timing.callback_attempt_started_at_ms=null;
 assert.equal(analyze(value).message_date_to_callback_start_observed_ms,null);
 for(const telegram_message_date_s of [-1,1.5,'123',Number.MAX_SAFE_INTEGER])assert.throws(()=>analyze({...sample(),telegram_message_date_s}));
});
