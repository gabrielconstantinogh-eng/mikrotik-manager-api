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
 console.error('MKM_NOTIFICATION_PROVIDER_PREFLIGHT_FAILED',codes.includes(e.message)?e.message:'CREDENTIAL_OR_NETWORK_ERROR');
 if(e.message==='BREVO_SENDER_CHECK'){
  if(Number.isInteger(e.httpStatus)&&e.httpStatus>=100&&e.httpStatus<=599)console.error('BREVO_HTTP_STATUS',e.httpStatus);
  const allowed=['unauthorized','permission_denied','forbidden','invalid_parameter','document_not_found','not_found','too_many_requests','rate_limit','internal_server_error','invalid_api_key','ip_not_authorized','UNCLASSIFIED'];
  console.error('BREVO_PROVIDER_CODE',allowed.includes(e.providerCode)?e.providerCode:'UNCLASSIFIED');
  if(['IP_RESTRICTION','KEY_REJECTED','PERMISSION_RESTRICTION'].includes(e.hint))console.error('BREVO_DIAGNOSTIC_HINT',e.hint);
 }
 process.exitCode=1;
});
