#!/usr/bin/env python3
"""Opt-in read-only WAN evidence on the real LAB-MIKROTIK. Run as root on VPS."""
import os
from pathlib import Path
import subprocess

repo = Path(__file__).resolve().parents[2]
assert os.geteuid() == 0, "Root required to assume the monitor identity"
assert not (repo / ".env").exists(), "Use the disposable checkout"
assert subprocess.check_output(["git", "-C", str(repo), "branch", "--show-current"], text=True).strip() == "feature/stage-12-notifications"
relative = "src/integrations/routeros/routerosRestClient.js"
source = subprocess.check_output(["git", "-C", str(repo), "show", "HEAD:" + relative], text=True)
unit = "mikrotik-monitor.service"

def prop(name):
    return subprocess.check_output(["systemctl", "show", unit, "-p", name, "--value"], text=True).strip()

pid = int(prop("MainPID"))
assert pid > 1, "Monitor inactive"
runtime = os.path.realpath("/opt/mkm-primary-runtime")
cwd = os.readlink(f"/proc/{pid}/cwd")
node = os.readlink(f"/proc/{pid}/exe")
assert os.path.isfile(runtime + "/" + relative), "Runtime missing"
with open(f"/proc/{pid}/environ", "rb") as f:
    env = dict(item.decode().split("=", 1) for item in f.read().split(b"\0") if b"=" in item)
status = {}
with open(f"/proc/{pid}/status") as f:
    for line in f:
        key, _, value = line.partition(":")
        status[key] = value.strip()
uid = int(status["Uid"].split()[1])
gid = int(status["Gid"].split()[1])
groups = list(map(int, status["Groups"].split()))
assert uid != 0 and int(prop("MainPID")) == pid, "Unexpected worker identity"
script = r"""
const root=process.argv[1],source=process.argv[2];
const Module=require('node:module'),path=require('node:path'),net=require('node:net');
require(root+'/node_modules/dotenv').config({quiet:true});
if(process.env.MKM_DEPLOYMENT_PROFILE!=='primary'||process.env.MKM_MONITOR_TRANSPORT_ENABLED!=='1'){
 console.error('INVALID_PROFILE');process.exit(1);
}
// Compile only the reviewed feature client in memory, resolving dependencies
// against the installed runtime. Nothing in the runtime is modified.
const file=path.join(root,'src/integrations/routeros/routerosRestClient.js');
const mod=new Module(file,module);
mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));
mod._compile(source,file);
const {RouterOSRestClient}=mod.exports;
const pool=require(root+'/src/config/database');
const {getMonitoringCredentials}=require(root+'/src/modules/monitoring/configuration/monitoringRepository');
const {acquireMonitoringLock}=require(root+'/src/modules/monitoring/engine/monitoringLockService');
const {probeLink}=require(root+'/src/modules/monitoring/network/linkProbeService');
const project=(r,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(r,k)).map(k=>[k,r[k]]));
const print=(label,value)=>console.log(label,JSON.stringify(value));
const flag=v=>v===true||v==='true';
(async()=>{
 let lock;
 try{
  const db=await pool.query('SELECT current_database() AS name');
  if(db.rows[0].name!=='mikrotik_manager')throw Error('UNEXPECTED_DATABASE');
  const result=await pool.query("SELECT id::text,name,host FROM equipments WHERE host=$1 AND provisioning_reservation_id IS NOT NULL",['10.11.0.4']);
  if(result.rowCount!==1||result.rows[0].name!=='LAB-MIKROTIK')throw Error('LAB_NOT_FOUND');
  const equipment=result.rows[0];
  for(let i=0;i<15&&!lock;i++){
   lock=await acquireMonitoringLock(pool,()=>process.exit(2),'-'+equipment.id,{reuse:false});
   if(!lock)await new Promise(r=>setTimeout(r,1000));
  }
  if(!lock)throw Error('MONITOR_BUSY');
  const credentials=await getMonitoringCredentials(equipment.id);
  if(!credentials||credentials.transport!=='isolated')throw Error('TRANSPORT_UNAVAILABLE');
  const client=new RouterOSRestClient(credentials);
  const identity=await client.getIdentity();
  const names=(Array.isArray(identity)?identity:[identity]).map(r=>r?.name);
  if(names.length!==1||names[0]!=='LAB-MIKROTIK')throw Error('IDENTITY_MISMATCH');
  print('IDENTITY',names[0]);
  let failures=0;
  async function read(label,method,projection){
   try{
    const data=await method();
    if(!Array.isArray(data))throw Error('INVALID_RESPONSE');
    print(label,projection(data));return data;
   }catch(error){failures++;print(label,{error:error.code||error.name,statusCode:error.statusCode??null});return null;}
  }
  const addresses=await read('WAN_ADDRESSES',()=>client.getIpAddresses(),rows=>rows.filter(r=>['ether1','vlan250-claro'].includes(r['actual-interface']||r.interface)).map(r=>project(r,['interface','actual-interface','address','disabled','invalid'])));
  await read('DEFAULT_ROUTES',()=>client.getRoutes(),rows=>({
   total:rows.length,missingTable:rows.filter(r=>!r['routing-table']).length,
   nonDefaultProbeRoutes:rows.filter(r=>['mkm-probe-vivo','mkm-probe-claro'].includes(r['routing-table'])&&r['dst-address']!=='0.0.0.0/0').length,
   defaults:rows.filter(r=>r['dst-address']==='0.0.0.0/0').map(r=>project(r,['dst-address','routing-table','gateway','immediate-gw','distance','active','disabled','ecmp','blackhole','unreachable','prohibit','type','dynamic','inactive']))
  }));
  await read('ROUTING_TABLES',()=>client.getRoutingTables(),r=>r);
  await read('ROUTING_RULES',()=>client.getRoutingRules(),r=>r);
  await read('MANGLE_ACTIONS',()=>client.getMangleActions(),r=>r);
  // Snapshot of the management tunnel; never print peer keys, preshared
  // keys, addresses, credentials or the unfiltered REST response.
  await read('WIREGUARD_MANAGEMENT',()=>client.getWireGuardPeers(),rows=>{
   const peers=rows.filter(r=>r.interface==='wg-mkm');
   return {peerCount:peers.length,peers:peers.map(r=>({
    disabled:r.disabled??null,
    handshakeAge:r['last-handshake']??null,
    persistentKeepalive:r['persistent-keepalive']??null,
    rxBytes:r.rx??null,
    txBytes:r.tx??null,
    endpointConfigured:typeof r['endpoint-address']==='string'&&r['endpoint-address'].length>0,
    currentEndpointKnown:typeof r['current-endpoint-address']==='string'&&r['current-endpoint-address'].length>0
   }))};
  });
  for(const name of ['ether1','vlan250-claro']){
   const found=(addresses??[]).filter(r=>(r['actual-interface']||r.interface)===name&&!flag(r.disabled)&&!flag(r.invalid)&&net.isIPv4(String(r.address).split('/')[0]));
   if(found.length!==1){print('PROBE',{interfaceName:name,status:'unknown',reason:'address_missing_or_ambiguous'});continue;}
   try{
    const p=await probeLink(client,{interfaceName:name,sourceAddress:found[0].address.split('/')[0]},{parallel:false});
    print('PROBE',project(p,['interfaceName','sourceAddress','probeStatus','sent','received','packetLoss','latencyAvg','collectedAt']));
   }catch(error){failures++;print('PROBE',{interfaceName:name,error:error.code||error.name});}
  }
  print('MKM_WAN_READONLY_COMPLETED',{readErrors:failures,pathVerified:false});
 }finally{try{if(lock)await lock.release();}finally{await pool.end();}}
})().catch(e=>{console.error('MKM_WAN_READONLY_FAILED',e.code||e.name);process.exitCode=1;});
"""
os.chdir(cwd)
os.setgroups(groups)
os.setgid(gid)
os.setuid(uid)
os.execve(node,[node,"-e",script,runtime,source],env)
