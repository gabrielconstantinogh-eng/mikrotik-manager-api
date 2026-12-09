// Local DBA tool. No API credentials, no generic SQL or kernel modification.
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const {id,key,releaseAbandoned}=require('../src/modules/provisioning/lifecycleOperator');
const exec=promisify(execFile),env={PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LC_ALL:'C',HOME:'/nonexistent'};
async function run(bin,args){return (await exec(bin,args,{env,timeout:25000,maxBuffer:1048576,encoding:'utf8'})).stdout.trim();}
async function main(){
 if(process.getuid()!==0||process.env.MKM_LIFECYCLE_ENABLED!=='1')throw Error('DISABLED');
 const [action,r,a,flag,...extra]=process.argv.slice(2);
 if(extra.length||!['request','finalize','release-abandoned','expire','status'].includes(action))throw Error('INVALID_ARGS');
 const db=process.env.MKM_LIFECYCLE_DB_NAME,port=process.env.MKM_LIFECYCLE_DB_PORT,socket=process.env.MKM_LIFECYCLE_DB_SOCKET;
 if(!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(db||'')||! /^[1-9]\d{0,4}$/.test(port||'')||Number(port)>65535||socket!=='/run/postgresql')throw Error('INVALID_DB');
 const sql=async statement=>run('/usr/sbin/runuser',['-u','postgres','--','/usr/bin/psql','-X','-w','-At','-v','ON_ERROR_STOP=1','-h',socket,'-p',port,'-d',db,'-c',statement]);
 let result;
 if(action==='status'){
  if(a!==undefined||flag!==undefined)throw Error('INVALID_ARGS');id(r);
  const output=await sql(`SELECT jsonb_build_object('id',r.id::text,'state',r.state,'host',host(r.address),'pool_enabled',p.enabled,'desired',w.desired_state,'observed',w.observed_state,'requested_at',l.requested_at,'isolated_at',l.isolated_at,'released_at',l.released_at) FROM public.provisioning_reservations r JOIN public.provisioning_address_pool p ON p.address=r.address LEFT JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id LEFT JOIN public.provisioning_lifecycle l ON l.reservation_id=r.id WHERE r.id=${r}`);
  result=output?JSON.parse(output):{status:'not_found'};
 }else if(action==='expire'){
  if(a!=='--apply'||flag!==undefined||! /^[1-9]\d?$/.test(r||'')||Number(r)>50)throw Error('INVALID_ARGS');
  result=JSON.parse(await sql(`SELECT public.mkm_lifecycle_expire(${r})`));
 }else{
  id(r);id(a);if(flag!=='--apply')throw Error('EXPLICIT_AUTHORIZATION_REQUIRED');
  if(action==='request')result={status:await sql(`SELECT public.mkm_lifecycle_request(${r},${a},'operator')`)};
  if(action==='finalize')result={status:await sql(`SELECT public.mkm_lifecycle_finalize(${r},${a})`)};
  if(action==='release-abandoned'){
   const hub=key(process.env.MKM_LIFECYCLE_HUB_PUBLIC_KEY);
   result={status:await releaseAbandoned({reservationId:r,actorId:a,
    async readTarget(i){const o=await sql(`SELECT jsonb_build_object('id',r.id::text,'state',r.state,'host',host(r.address),'public_key',r.public_key,'isolated',l.isolated_at IS NOT NULL,'pool_was_enabled',l.pool_was_enabled,'activated',EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=r.id)) FROM public.provisioning_reservations r JOIN public.provisioning_lifecycle l ON l.reservation_id=r.id WHERE r.id=${i}`);return o?JSON.parse(o):null;},
    async inspect(){const wg=async property=>run('/usr/sbin/ip',['netns','exec','mkm-vpn','/usr/bin/wg','show','mkm-hub',property]);if(await wg('public-key')!==hub)throw Error('HUB_IDENTITY_MISMATCH');const peers=await wg('allowed-ips');if(await wg('public-key')!==hub)throw Error('HUB_IDENTITY_MISMATCH');return peers;},
    async release(i,actor,checked){if(! /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(checked))throw Error('INVALID_TIME');return sql(`SELECT public.mkm_lifecycle_release_abandoned(${i},${actor},'${checked}'::timestamptz)`);}
   })};
  }
 }
 console.log(JSON.stringify(result));if(['denied','busy','waiting','not_found'].includes(result.status))process.exitCode=2;
}
main().catch(()=>{console.error('Lifecycle: FAILED_OR_UNKNOWN; preservar quarentena e consultar status');process.exitCode=1;});
