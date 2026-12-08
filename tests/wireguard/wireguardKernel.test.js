const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtempSync,writeFileSync,readlinkSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createWireguardAdapter}=require('../../src/modules/wireguard/wireguardAdapter');
const {reconcileAll}=require('../../src/modules/wireguard/wireguardAgent');

test('WireGuard real em namespace descartável: criação, conflito, recuperação e revogação',{
    skip:process.env.WIREGUARD_TEST_NETNS!=='1' && 'Execute somente com unshare --net',
    timeout:30000
},async t=>{
    // Fail closed even if the flag is accidentally set in the host namespace.
    assert.notEqual(readlinkSync('/proc/self/ns/net'),readlinkSync('/proc/1/ns/net'));
    const ip=(...args)=>execFileSync('/usr/sbin/ip',args,{encoding:'utf8'});
    const wg=(...args)=>execFileSync('/usr/bin/wg',args,{encoding:'utf8'});
    assert.deepEqual(JSON.parse(ip('-j','link','show')).map(i=>i.ifname),['lo']);
    const name='mkm-lab';
    const dir=mkdtempSync(join(tmpdir(),'mkm-wg-key-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const privateKey=wg('genkey');
    const file=join(dir,'hub.key');
    writeFileSync(file,privateKey,{mode:0o600});
    const pub=()=>execFileSync('/usr/bin/wg',['pubkey'],{input:wg('genkey'),encoding:'utf8'}).trim();
    const peer=pub(),legacy=pub();
    function create(){
        ip('link','add','dev',name,'type','wireguard');
        wg('set',name,'private-key',file);
    }
    create();
    t.after(()=>{try{ip('link','del','dev',name);}catch{}});
    const hub=wg('show',name,'public-key').trim();
    const adapter=createWireguardAdapter({name,hubPublicKey:hub});
    const row={id:'1',address:'10.10.0.4',public_key:peer,desired_state:'present',claimed_at:null,enabled:true};
    let observed;
    const repo={
        list:async()=>[{...row}],
        claim:async()=>{row.claimed_at='claimed';return true;},
        stillDesired:async(id,state)=>row.desired_state===state,
        record:async(id,state,result,error)=>{observed={result,error};}
    };
    const run=()=>reconcileAll({repo,wg:adapter});
    wg('set',name,'peer',legacy,'allowed-ips','10.10.0.0/24');
    await run();
    assert.equal(observed.result,'conflict');
    assert.equal((await adapter.inspect()).has(peer),false);
    wg('set',name,'peer',legacy,'allowed-ips','10.10.0.5/32');
    await run();
    assert.equal(observed.result,'installed');
    assert.deepEqual((await adapter.inspect()).get(peer),['10.10.0.4/32']);
    ip('link','del','dev',name);
    create(); // Simulate re-created hub interface after a restart, same identity.
    await run();
    assert.equal(observed.result,'installed');
    wg('set',name,'peer',legacy,'allowed-ips','10.10.0.5/32');
    row.desired_state='absent';
    await run();
    assert.equal(observed.result,'absent');
    const peers=await adapter.inspect();
    assert.equal(peers.has(peer),false);
    assert.equal(peers.has(legacy),true);
});
