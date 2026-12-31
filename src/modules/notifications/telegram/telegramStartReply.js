'use strict';
const {id}=require('../recipientVault');
// Reservation happens inside the receipt transaction; send happens only
// after commit. A crash may lose a reply; user can request /start again.
function createTelegramStartReply({vault,telegram}={}){
 if(typeof vault?.seal!=='function'||typeof telegram?.sendMessage!=='function')throw Error('Start reply dependencies required');
 async function reserve(client,chatId){
  id(chatId,'chatId');
  const lookup=vault.seal({userId:'1',channel:'telegram',destination:chatId}).destinationLookup;
  const r=await client.query('SELECT public.mkm_notify_rate_telegram_start($1) AS allowed',[lookup]);
  return r.rows?.length===1&&r.rows[0].allowed===true;
 }
 async function send(client,chatId,signal){
  try{
   await telegram.sendMessage({chatId,text:'MikroTik Manager — seu Chat ID privado: '+chatId+'\nCopie somente este número para a Central de Notificações do MKM. Depois confirme o desafio recebido aqui. O número sozinho não ativa alertas.',signal});
  }catch(e){
   if(e?.code==='RATE_LIMITED'){
    const n=Number.isSafeInteger(e.retryAfter)&&e.retryAfter>0?Math.min(e.retryAfter,86400):60;
    await client.query('SELECT public.mkm_notify_pause_telegram($1::integer)',[n]);
   }
   // No retry of uncertain external acceptance and no private text in logs.
  }
 }
 return Object.freeze({reserve,send});
}
module.exports={createTelegramStartReply};
