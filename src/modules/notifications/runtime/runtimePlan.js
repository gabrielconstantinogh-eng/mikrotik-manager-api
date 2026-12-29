'use strict';
// Fixed identities for future peer grants; no password or connection URL.
const ROLES=Object.freeze({
 telegram:'mkm_notify_telegram',
 'telegram-poll':'mkm_notify_poll',
 email:'mkm_notify_email',
 digest:'mkm_notify_digest',
 maintenance:'mkm_notify_maintenance',
 publisher:'mkm_notify_publish'
});
function runtimePlan({mode,enabled='0'}={}){
 if(!Object.hasOwn(ROLES,mode)||!['0','1'].includes(enabled))throw Error('Invalid runtime configuration');
 return Object.freeze({mode,enabled:enabled==='1',database:Object.freeze({
  host:'/run/postgresql',port:5432,database:'mikrotik_manager',user:ROLES[mode],
  password:'',ssl:false,options:'-c search_path=pg_catalog,public -c lock_timeout=5000 -c idle_in_transaction_session_timeout=30000',
  max:3,connectionTimeoutMillis:5000,statement_timeout:10000,application_name:'mkm-notify-'+mode
 })});
}
module.exports={runtimePlan,ROLES};
