import { api, fetch as http } from 'sdk';

// Fixed public test markers only. Never sends credentials, owner data, update
// identifiers, or arbitrary URLs. It does not alter native or relay storage.
const ORIGIN='https://receiver.example.invalid';
const START=ORIGIN+'/bridge/serverless/redirect-probe';
const TARGET=ORIGIN+'/bridge/serverless/redirect-target';
export default async function dotTransportProbe(input={},ctx={}){
  if(!input||Array.isArray(input)||Object.keys(input).length||!ctx||Array.isArray(ctx)||Object.keys(ctx).length)return {probe_version:1,ok:false};
  const me=await api.getMe();
  const result={probe_version:1,bot_id:me.id,baseline_ok:false,manual_status:null,manual_url_initial:false,manual_url_target:false,manual_threw:false,error_mode_threw:false,error_mode_status:null};
  try{const r=await http(TARGET,{method:'GET'});result.baseline_ok=r.status===200&&r.url===TARGET;}catch{}
  try{const r=await http(START,{method:'POST',redirect:'manual',headers:{'content-type':'application/json'},body:'{"probe":"dot-serverless-no-data-v1"}'});result.manual_status=Number.isInteger(r.status)?r.status:null;result.manual_url_initial=r.url===START;result.manual_url_target=r.url===TARGET;}catch{result.manual_threw=true;}
  try{const r=await http(START,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:'{"probe":"dot-serverless-no-data-v1"}'});result.error_mode_status=Number.isInteger(r.status)?r.status:null;}catch{result.error_mode_threw=true;}
  return result;
}
