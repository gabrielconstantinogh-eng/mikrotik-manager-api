'use strict';
// Test transport only: never calls fetch or opens a socket. Actual provider
// clients still validate requests and decode HTTP-like responses.
const {createTelegramClient}=require('../../../src/modules/notifications/telegram/telegramClient');
const {createBrevoClient}=require('../../../src/modules/notifications/email/brevoClient');
const TOKEN='12345:fixture_bot_not_a_real_token';
const KEY='fixture-brevo-not-a-real-key';
function createSimulatedProviders({updates=[],telegramOutcomes=[],emailOutcomes=[],onAccepted=()=>{}}={}){
 let messageId=0;
 const counts={telegram:0,email:0,poll:0};
 const replies={telegram:[...telegramOutcomes],email:[...emailOutcomes]};
 const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
 async function fetchImpl(url,options){
  if(options?.signal?.aborted)throw Error('Fixture aborted');
  if(options?.method!=='POST'||options.redirect!=='error')throw Error('Fixture request refused');
  const body=JSON.parse(options.body);
  if(url==='https://api.telegram.org/bot'+TOKEN+'/getMe')return json({ok:true,result:{id:12345,is_bot:true,username:'fixture_bot'}});
  if(url==='https://api.telegram.org/bot'+TOKEN+'/getUpdates'){
   counts.poll++;
   return json({ok:true,result:updates.filter(u=>u.update_id>=(body.offset??0)).slice(0,100)});
  }
  const channel=url==='https://api.telegram.org/bot'+TOKEN+'/sendMessage'?'telegram':
   url==='https://api.brevo.com/v3/smtp/email'?'email':null;
  if(!channel)throw Error('Unexpected fixture endpoint');
  if(channel==='email'&&options.headers['api-key']!==KEY)throw Error('Unexpected fixture credential');
  counts[channel]++;
  const outcome=replies[channel].shift()??'accepted';
  if(outcome==='rate_limited')return channel==='telegram'?json({ok:false,error_code:429,parameters:{retry_after:2}},429):json({},429,{'retry-after':'2'});
  if(outcome==='invalid_response')return new Response('invalid json',{status:channel==='email'?201:200});
  if(outcome==='transport_failure')throw Error('Fixture transport failure');
  if(!['accepted','accepted_then_lost'].includes(outcome))throw Error('Unknown fixture outcome');
  // No message body or destination in simulated acceptance records.
  await onAccepted({channel,sequence:++messageId});
  if(outcome==='accepted_then_lost')throw Error('Fixture lost acknowledgement');
  return channel==='telegram'?json({ok:true,result:{message_id:messageId,chat:{id:body.chat_id}}}):json({messageId:'fixture-'+messageId},201);
 }
 return Object.freeze({telegramFactory:()=>createTelegramClient({token:TOKEN,fetchImpl}),
  brevoFactory:()=>createBrevoClient({apiKey:KEY,senderEmail:'sender@example.org',fetchImpl}),
  counts:()=>({...counts})});
}
module.exports={createSimulatedProviders};
