'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createWireguardAdapter}=require('../../src/modules/wireguard/wireguardAdapter');
const {reconcilePeer}=require('../../src/modules/wireguard/wireguardAgent');
const hub=Buffer.alloc(32,1).toString('base64');
const peer=Buffer.alloc(32,2).toString('base64');

test('primary adapter refuses lab interface and addresses before kernel calls',async()=>{
    const run=async()=>{throw Error('unexpected kernel call');};
    assert.throws(()=>createWireguardAdapter({profile:'primary',name:'mkm-hub',hubPublicKey:hub,run}),{code:'INVALID_INTERFACE'});
    const wg=createWireguardAdapter({profile:'primary',name:'mkm-primary',hubPublicKey:hub,run});
    await assert.rejects(wg.add(peer,'10.10.0.4'),{code:'INVALID_ADDRESS'});
    await assert.rejects(wg.remove(peer,'10.10.0.4'),{code:'INVALID_ADDRESS'});
});

test('primary reconciliation installs only an exact primary peer',async()=>{
    const calls=[];
    let installed=false;
    const wg=createWireguardAdapter({profile:'primary',name:'mkm-primary',hubPublicKey:hub,run:async args=>{
        calls.push(args);
        if(args[0]==='show'&&args[2]==='public-key')return hub;
        if(args[0]==='show'&&args[2]==='allowed-ips')return installed?peer+' 10.11.0.4/32\n':'';
        if(args[0]==='set'){assert.deepEqual(args,['set','mkm-primary','peer',peer,'allowed-ips','10.11.0.4/32']);installed=true;return '';}
        throw Error('unexpected command');
    }});
    const records=[];
    const repo={claim:async()=>true,stillDesired:async()=>true,record:async(...args)=>records.push(args)};
    const row={id:'1',address:'10.11.0.4',public_key:peer,desired_state:'present',enabled:true};
    assert.equal(await reconcilePeer(row,repo,wg),'installed');
    assert.equal(calls.filter(a=>a[0]==='set').length,1);
    assert.deepEqual(records,[['1','present','installed']]);
    assert.equal(await reconcilePeer({...row,address:'10.10.0.4'},repo,wg),'error');
    assert.equal(calls.filter(a=>a[0]==='set').length,1);
});
