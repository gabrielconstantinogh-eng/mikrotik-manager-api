'use strict';
const {parseTelegramUpdate}=require('../../../src/modules/notifications/telegram/telegramUpdateParser');
const {id,normalizeDestination}=require('../../../src/modules/notifications/recipientVault');
const methods=Object.freeze({broker:['telegram.getMe','telegram.sendMessage','brevo.sendMessage'],'telegram-poll':['telegram.getMe','telegram.getUpdates','telegram.sendMessage'],telegram:['telegram.getMe','telegram.sendMessage'],email:['brevo.sendMessage'],digest:['brevo.sendMessage'],publisher:[],maintenance:[]});
function createLiveProviderPolicy({telegram,brevo,chatId,email}){
 id(chatId);email=normalizeDestination('email',email);
 let sent=0;
 return async function call(mode,method,args={}){
  if(!Object.hasOwn(methods,mode)||!methods[mode].includes(method)||!args||typeof args!=='object'||Array.isArray(args))throw Error('DENIED');
  if(method==='telegram.getMe')return telegram.getMe();
  if(method==='telegram.getUpdates'){
   const updates=await telegram.getUpdates({offset:args.offset,timeout:20});
   // Only minimal private messages from the operator's selected chat.
   // Preserve IDs for acknowledgments without copying other users' content.
   return updates.map(u=>{
    const p=parseTelegramUpdate(u);
    return p?.chatId===chatId?{update_id:u.update_id,message:{chat:{id:Number(chatId),type:'private'},from:{id:Number(chatId),is_bot:false},text:p.command==='start'?'/start':'/confirm '+p.recipientId+' '+p.challenge}}:{update_id:u.update_id};
   });
  }
  if(method==='telegram.sendMessage'&&args.chatId!==chatId)throw Error('DENIED');
  if(method==='brevo.sendMessage'&&args.to!==email)throw Error('DENIED');
  // Extra cap per disposable run, beyond persisted worker budgets.
  if(++sent>30)throw Error('DENIED');
  if(method==='telegram.sendMessage')return telegram.sendMessage({chatId,text:args.text});
  return brevo.sendMessage({to:email,subject:args.subject,text:args.text,html:args.html});
 };
}
module.exports={createLiveProviderPolicy};
