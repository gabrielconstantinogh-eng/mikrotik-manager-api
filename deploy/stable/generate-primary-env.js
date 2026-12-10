'use strict';
// Generate disabled worker configurations, never read the API .env.
const fs=require('node:fs');
const path=require('node:path');
const {deploymentProfile}=require('../../src/config/deploymentProfile');
const p=deploymentProfile('primary');
const out=process.argv[2],hub=process.argv[3],fingerprint=process.argv[4];
if(process.argv.length!==5||!path.isAbsolute(out)||fs.existsSync(out)||! /^[A-Za-z0-9+/]{43}=$/.test(hub)||Buffer.from(hub,'base64').toString('base64')!==hub||Buffer.from(hub,'base64').every(x=>x===0)||! /^[a-f0-9]{64}$/.test(fingerprint))throw Error('INVALID_CONFIG');
const db=prefix=>({[prefix+'_DB_SOCKET']:'/run/postgresql',[prefix+'_DB_NAME']:p.database,[prefix+'_DB_PORT']:p.dbPort});
const files={
 'agent.env':{...db('WIREGUARD_AGENT'),WIREGUARD_AGENT_INTERFACE:p.hub,WIREGUARD_AGENT_HUB_PUBLIC_KEY:hub,WIREGUARD_AGENT_ENABLED:0,WIREGUARD_AGENT_BOOTSTRAP_ENABLED:0},
 'monitor-transport.env':{...db('MKM_MONITOR'),MKM_MONITOR_TRANSPORT_SOCKET:p.monitorSocket,MKM_MONITOR_TRANSPORT_ENABLED:0,MKM_ACTIVATION_ENABLED:0},
 'bootstrap-proof.env':{...db('MKM_BOOTSTRAP'),MKM_BOOTSTRAP_PROOF_ENABLED:0,MKM_BOOTSTRAP_DELIVERY_ENABLED:0,MKM_ENROLLMENT_ENABLED:0},
 'certificate.env':{...db('MKM_CERT'),MKM_CERT_CA_CERT:p.caCertPath,MKM_CERT_CA_KEY:p.caKeyPath,MKM_CERT_CA_FINGERPRINT:fingerprint,MKM_CERTIFICATE_MANAGER_ENABLED:0,MKM_CERT_RENEWAL_SIGN_ENABLED:0,MKM_CERT_RENEWAL_PLAN_ENABLED:0},
 'certificate-renewal-listener.env':{...db('MKM_RENEWAL'),MKM_RENEWAL_LISTENER_ENABLED:0},
 'broker.env':{...db('MKM_GATEWAY'),MKM_GATEWAY_RUNTIME_ENABLED:0},
 'guard.env':{MKM_GATEWAY_GUARD_ENABLED:0,MKM_GATEWAY_HUB_PUBLIC_KEY:hub},
 'enrollment.env':{...db('MKM_ENROLLMENT'),MKM_ENROLLMENT_HUB_PUBLIC_KEY:hub,MKM_ENROLLMENT_KEY_DIRECTORY:p.maintenanceKeys,MKM_ENROLLMENT_ENABLED:0,MKM_ENROLLMENT_GC_ENABLED:0},
 'maintenance.env':{...db('MKM_MAINTENANCE'),MKM_MAINTENANCE_KEYS_DIR:p.maintenanceKeys,MKM_MAINTENANCE_ENABLED:0},
 'maintenance-renewal.env':{MKM_MAINTENANCE_CA_CERT:p.caCertPath,MKM_MAINTENANCE_RENEWAL_ENABLED:0,MKM_MAINTENANCE_SWITCH_ENABLED:0},
 'maintenance-batch.env':{MKM_MAINTENANCE_BATCH_ENABLED:0},
 'renewal-verifier.env':{...db('MKM_VERIFY'),MKM_RENEWAL_VERIFY_ENABLED:0,MKM_MONITOR_TRANSPORT_ENABLED:0,MKM_MONITOR_TRANSPORT_SOCKET:p.monitorSocket,MKM_MANAGED_CA_PATH:p.caCertPath},
 'decommission.env':{...db('MKM_DECOMMISSION'),MKM_DECOMMISSION_WORKER_ENABLED:0,MKM_DECOMMISSION_HUB_PUBLIC_KEY:hub}
};
fs.mkdirSync(out,{mode:0o700});
for(const [name,values] of Object.entries(files)){
 const lines=Object.entries({MKM_DEPLOYMENT_PROFILE:'primary',...values}).map(([k,v])=>k+'='+v);
 fs.writeFileSync(path.join(out,name),lines.join('\n')+'\n',{mode:0o600,flag:'wx'});
}
console.log('Generated '+Object.keys(files).length+' disabled environment files.');
