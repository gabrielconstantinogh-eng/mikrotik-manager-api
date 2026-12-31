'use strict';
const {loadRuntimeCredentials}=require('./runtimeCredentials');
const {createTelegramClient}=require('../telegram/telegramClient');
const {createBrevoClient}=require('../email/brevoClient');
const {createEnrollmentBroker}=require('./enrollmentBroker');
const {createEnrollmentServer}=require('./enrollmentTransport');
// Shared by candidate entrypoint and isolated readiness tests. No startup,
// listener or provider request on import or construction.
function composeEnrollment({pool,directory,telegramFactory=createTelegramClient,brevoFactory=createBrevoClient}={}){
 const telegram=loadRuntimeCredentials({mode:'telegram',directory});
 const email=loadRuntimeCredentials({mode:'email',directory});
 return createEnrollmentServer({broker:createEnrollmentBroker({
  pool,vault:telegram.vault,telegram:telegramFactory({token:telegram.token}),
  brevo:brevoFactory({apiKey:email.apiKey,senderEmail:email.senderEmail}),botId:telegram.botId
 })});
}
module.exports={composeEnrollment};
