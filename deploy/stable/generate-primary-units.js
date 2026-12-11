#!/usr/bin/env node
// Generate primary unit files from reviewed existing templates. No installation.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const out=process.argv[2];
if(process.argv.length!==3||!path.isAbsolute(out)||fs.existsSync(out))throw Error('Supply a new absolute output directory');
const entries=[
 ['wireguard','wireguard-agent'],['wireguard','monitor-transport'],
 ['bootstrap','bootstrap-proof'],['certificates','certificate-renewal-listener'],
 ['certificates','certificate-bootstrap'],['certificates','certificate-renewal-plan'],['certificates','certificate-renewal-sign'],
 ['gateway','gateway-broker'],['gateway','gateway-guard'],
 ['maintenance','maintenance-enrollment'],['maintenance','maintenance-enrollment-probe'],
 ['maintenance','maintenance-batch'],['maintenance','renewal-verify-batch'],['lifecycle','decommission']
];
const replacements={
 'mkm_decommission_worker':'mkm_primary_decommission','mkm-decommission-netns':'mkm-primary-decommission-netns',
 '/opt/mikrotik-manager/lifecycle-runtime':'/opt/mkm-primary-runtime',
 'mkm_wireguard_agent':'mkm_primary_wg_agent','mkm_monitor_transport':'mkm_primary_monitor_transport',
 'mkm_bootstrap_proof':'mkm_primary_proof','mkm_certificate_manager':'mkm_primary_cert_manager',
 'mkm_certificate_renewal':'mkm_primary_cert_renewal','mkm_gateway_transport':'mkm_primary_transport',
 'mkm_gateway_guard':'mkm_primary_gateway_guard','mkm_gateway_frontend':'mkm_primary_gateway_frontend',
 'mkm_maintenance':'mkm_primary_maintenance','mkm_renewal_verify':'mkm_primary_renewal_verify',
 'mkm-vpn':'mkm-primary-vpn','10.10.0.0/24':'10.11.0.0/24',
 'mkm-gateway-netns':'mkm-primary-gateway-netns','mkm-renewal-netns':'mkm-primary-renewal-netns',
 'mkm-maintenance-netns':'mkm-primary-maintenance-netns',
 'mkm-gateway-broker.sock':'mkm-primary-gateway-broker.sock','mkm-gateway-guard.sock':'mkm-primary-gateway-guard.sock',
 'mkm-enrollment-probe.sock':'mkm-primary-enrollment-probe.sock',
 'mkm-monitor-transport':'mkm-primary-monitor-transport','mkm-wireguard-agent':'mkm-primary-wireguard-agent',
 'mkm-certificate-manager':'mkm-primary-certificate-manager',
 '/opt/mikrotik-manager/wireguard-agent':'/opt/mkm-primary-runtime',
 '/opt/mikrotik-manager/enrollment-runtime':'/opt/mkm-primary-runtime',
 '/opt/mkm-gateway-runtime':'/opt/mkm-primary-runtime',
 '/etc/mikrotik-manager/maintenance/keys':'/etc/mikrotik-manager/primary/maintenance/keys',
 'mikrotik-wireguard-hub.service':'mkm-primary-hub.service'
};
const envFiles={
 'lifecycle/decommission.env':'decommission.env',
 'wireguard/agent.env':'agent.env','wireguard/monitor-transport.env':'monitor-transport.env',
 'wireguard/bootstrap-proof.env':'bootstrap-proof.env',
 'certificates/certificate-renewal-listener.env':'certificate-renewal-listener.env',
 'certificates/certificate-manager.env':'certificate.env',
 'gateway/broker.env':'broker.env','gateway/guard.env':'guard.env',
 'maintenance/enrollment.env':'enrollment.env','maintenance/maintenance.env':'maintenance.env',
 'maintenance/maintenance-renewal.env':'maintenance-renewal.env',
 'maintenance/maintenance-batch.env':'maintenance-batch.env',
 'maintenance/renewal-verifier.env':'renewal-verifier.env'
};
fs.mkdirSync(out,{mode:0o700});
const units=[];
for(const [dir,name] of entries){
 for(const suffix of ['.service','.socket','@.service','.timer']){
  const file=path.join(root,'deploy',dir,'mikrotik-'+name+suffix);
  if(!fs.existsSync(file))continue;
  let c=fs.readFileSync(file,'utf8');
  for(const [old,value] of Object.entries(replacements))c=c.replaceAll(old,value);
  for(const [old,value] of Object.entries(envFiles))c=c.replaceAll('/etc/mikrotik-manager/'+old,'/etc/mikrotik-manager/primary/services/'+value);
  c=c.replace(/mikrotik-([a-z-]+\.(?:service|socket|timer))/g,'mkm-primary-$1');
  if(suffix.endsWith('.service')){
   c=c.replace('[Unit]','[Unit]\nPartOf=mkm-primary-runtime.target');
   c=c.replace('[Service]','[Service]\nEnvironment=MKM_DEPLOYMENT_PROFILE=primary');
   if(name==='monitor-transport')c=c.replace('Group=mikrotik-api','Group=mkm_primary_monitor_frontend');
   if(name==='renewal-verify-batch')c=c.replace('SupplementaryGroups=mikrotik-api','SupplementaryGroups=mkm_primary_monitor_frontend');
   if(name==='gateway-broker'||name==='gateway-guard')c=c.replace('InaccessiblePaths=-/etc/mikrotik-manager/maintenance','InaccessiblePaths=-/etc/mikrotik-manager/primary/maintenance');
   if(name==='gateway-guard')c=c.replace('-/etc/mikrotik-manager/maintenance','-/etc/mikrotik-manager/primary/maintenance');
   if(['bootstrap-proof','monitor-transport'].includes(name))c=c.replace('NetworkNamespacePath=/run/netns/mkm-primary-vpn','NetworkNamespacePath=/run/netns/mkm-primary-vpn\nBindReadOnlyPaths=/run/netns/mkm-primary-vpn:/run/mkm-primary-bootstrap-netns');
   if(name==='wireguard-agent')c=c.replace('NetworkNamespacePath=/run/netns/mkm-primary-vpn','NetworkNamespacePath=/run/netns/mkm-primary-vpn\nBindReadOnlyPaths=/run/netns/mkm-primary-vpn:/run/mkm-primary-agent-netns');
   if(name==='maintenance-batch')c=c.replace('StateDirectory=mkm-maintenance-renewal','StateDirectory=mikrotik-manager/primary/renewal');
   if(name==='renewal-verify-batch')c=c.replace('StateDirectory=mkm-renewal-verify-batch','StateDirectory=mikrotik-manager/primary/verify');
   if(name!=='certificate-bootstrap'&&name!=='certificate-renewal-plan'&&name!=='certificate-renewal-sign')c=c.replace('[Service]','[Service]\nInaccessiblePaths=-/etc/mikrotik-manager/primary/pki/ca.key -/etc/mikrotik-manager/primary/wireguard/hub.key');
  }else c=c.replace('[Unit]','[Unit]\nPartOf=mkm-primary-runtime.target');
  const dest='mkm-primary-'+name+suffix;
  fs.writeFileSync(path.join(out,dest),c,{mode:0o644});
  units.push(dest);
 }
}
fs.writeFileSync(path.join(out,'mkm-primary-hub.service'),fs.readFileSync(path.join(__dirname,'mkm-primary-hub.service'),'utf8').replace('[Unit]','[Unit]\nPartOf=mkm-primary-runtime.target'),{mode:0o644});
const wants=units.filter(n=>n.endsWith('.timer')||n.endsWith('.socket')||['mkm-primary-monitor-transport.service','mkm-primary-bootstrap-proof.service','mkm-primary-certificate-renewal-listener.service'].includes(n));
fs.writeFileSync(path.join(out,'mkm-primary-runtime.target'),'[Unit]\nDescription=MKM primary runtime (enable only after integrated validation)\nRequires=mkm-primary-hub.service\nAfter=mkm-primary-hub.service\nWants='+wants.join(' ')+'\n\n[Install]\nWantedBy=multi-user.target\n',{mode:0o644});
console.log('Generated '+(units.length+2)+' primary units; none installed.');
