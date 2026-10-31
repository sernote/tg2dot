import {db,api} from 'sdk';
import {createUxControl} from '../lib/ux-control.js';
import {deliverySchema} from '../lib/delivery-state.js';
export default async function dotDeliveryControl(input,ctx){
 if(!input||Object.keys(input).length!==1||!['status','prepare','prepare_fresh'].includes(input.operation))return {ok:false,code:'invalid_delivery_arguments'};
 const base=await createUxControl({db,api,readOnlyRelayDisabled:true})({operation:'status'},ctx);
 const fresh=input.operation==='prepare_fresh';
 if(!base.ok||!base.prepared||(fresh?base.enabled:!base.enabled)||base.question_admission_enabled||((input.operation==='prepare'||fresh)&&!base.relay_enabled))return {ok:false,code:'delivery_preconditions_failed'};
 try{return {ok:true,version:1,prepared:await deliverySchema(db,input.operation==='prepare'||fresh),bot_id:base.bot_id,chat_id:base.chat_id,sender_id:base.sender_id,enabled:base.enabled,question_admission_enabled:base.question_admission_enabled,relay_enabled:base.relay_enabled,automatic_retry_allowed:false};}catch{return {ok:false,code:'delivery_schema_mismatch'};}
}
