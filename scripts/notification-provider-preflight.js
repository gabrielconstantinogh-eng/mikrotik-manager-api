'use strict';
const {verifyProviders}=require('../src/modules/notifications/runtime/providerPreflight');
verifyProviders({directory:process.env.CREDENTIALS_DIRECTORY}).then(r=>{
 console.log('MKM_TELEGRAM_IDENTITY_OK');
 console.log('MKM_TELEGRAM_NO_WEBHOOK_OK');
 console.log('Bot: @'+r.botUsername);
 console.log('MKM_BREVO_ACTIVE_SENDER_OK');
 console.log('MKM_NOTIFICATION_PROVIDER_PREFLIGHT_OK');
}).catch(e=>{
 const codes=['BOT_IDENTITY','BOT_WEBHOOK_CHECK','BOT_WEBHOOK_ACTIVE_OR_UNKNOWN','BREVO_SENDER_CHECK','BREVO_SENDER_INACTIVE_OR_MISSING'];
 console.error('MKM_NOTIFICATION_PROVIDER_PREFLIGHT_FAILED',codes.includes(e.message)?e.message:'CREDENTIAL_OR_NETWORK_ERROR');process.exitCode=1;
});
