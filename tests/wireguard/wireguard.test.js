const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createWireguardAdapter,parsePeers,overlaps,address,interfaceName,AgentError}=require('../../src/modules/wireguard/wireguardAdapter');
const {reconcileAll}=require('../../src/modules/wireguard/wireguardAgent');
const {withAgentLock}=require('../../src/modules/wireguard/wireguardRepository');
const {EventEmitter}=require('node:events');
const hub=Buffer.alloc(32,1).toString('base64');
const peer=Buffer.alloc(32,2).toString('base64');
const legacy=Buffer.alloc(32,3).toString('base64');
const host='10.10.0.4';

function fixture({claimed=false,desired='present',enabled=true,existing=[],failAdd=false}={}) {
    const peers=new Map(existing),calls=[],records=[];
    const row={id:'1',address:host,public_key:peer,desired_state:desired,claimed_at:claimed?'date':null,enabled};
    const repo={
        list:async()=>[{...row}],
        claim:async()=>{calls.push('claim');row.claimed_at='date';return true;},
        stillDesired:async(id,state)=>row.desired_state===state&&(state==='absent'||(row.enabled&&row.claimed_at!==null)),
        record:async(id,state,observed,error)=>{records.push({id,state,observed,error});}
    };
    const wg=createWireguardAdapter({name:'mkm-lab',hubPublicKey:hub,run:async args=>{
        calls.push(args);
        if(args[0]==='show') return args[2]==='public-key'?hub+'\n':
            [...peers].map(([k,ips])=>k+'\t'+(ips.join(' ')||'(none)')).join('\n');
        assert.equal(args[1],'mkm-lab');
        assert.equal(args[2],'peer');
        if(args[4]==='remove') peers.delete(args[3]);
        else {
            assert.equal(args[4],'allowed-ips');
            peers.set(args[3],[args[5]]);
            if(failAdd) {failAdd=false;throw new AgentError('WG_COMMAND_FAILED');}
        }
        return '';
    }});
    return {row,peers,calls,records,repo,wg,run:()=>reconcileAll({repo,wg}),
        mutations:()=>calls.filter(c=>Array.isArray(c)&&c[0]==='set'),
        last:()=>records.at(-1)};
}

test('Valida interface dedicada, IP, chave e CIDRs IPv4/IPv6',()=>{
    assert.equal(interfaceName('mkm-lab'),'mkm-lab');
    for(const name of ['wg0','mkm-','mkm-foo;id','mkm-123456789012','-mkm']) assert.throws(()=>interfaceName(name));
    for(const ip of ['10.10.0.1','10.10.0.3','10.10.0.255','10.10.0.04','10.10.0.4/32','8.8.8.8']) assert.throws(()=>address(ip));
    assert.equal(address('10.10.0.254'),'10.10.0.254');
    assert.equal(overlaps('0.0.0.0/0',host),true);
    assert.equal(overlaps('10.10.0.0/24',host),true);
    assert.equal(overlaps('10.10.1.0/24',host),false);
    assert.equal(overlaps('::/0',host),false);
    assert.throws(()=>overlaps('10.10.0.0/33',host));
    const parsed=parsePeers(peer+'\t10.10.0.4/32, fd00::/64\n'+legacy+'\t(none)\n');
    assert.deepEqual(parsed.get(peer),['10.10.0.4/32','fd00::/64']);
    assert.deepEqual(parsed.get(legacy),[]);
    assert.throws(()=>parsePeers(peer+'\t10.10.0.4/32\n'+peer+'\t10.10.0.5/32'));
});

test('Confere identidade do hub e consulta somente campos públicos',async()=>{
    const calls=[];
    const wg=createWireguardAdapter({name:'mkm-lab',hubPublicKey:hub,run:async args=>{
        calls.push(args);return legacy+'\n';
    }});
    await assert.rejects(wg.inspect(),{code:'HUB_IDENTITY_MISMATCH'});
    assert.deepEqual(calls,[['show','mkm-lab','public-key']]);
});

test('Persiste intenção antes de criar peer /32 e reconciliação repetida é idempotente',async()=>{
    const f=fixture();
    await f.run();
    assert.equal(f.last().observed,'installed');
    assert.deepEqual(f.peers.get(peer),[host+'/32']);
    assert.equal(f.mutations().length,1);
    assert.ok(f.calls.indexOf('claim')<f.calls.indexOf(f.mutations()[0]));
    await f.run();
    assert.equal(f.mutations().length,1);
    assert.equal(f.last().observed,'installed');
});

test('Não adota peer preexistente nem sobrepõe prefixos de terceiros',async()=>{
    for(const existing of [[[peer,[host+'/32']]],[[legacy,['10.10.0.0/24']]],[[legacy,['0.0.0.0/0']]]]){
        const f=fixture({existing});
        await f.run();
        assert.equal(f.last().observed,'conflict');
        assert.equal(f.mutations().length,0);
        assert.equal(f.row.claimed_at,null);
    }
});

test('Recupera perda de resposta após instalação e restaura peer ausente',async()=>{
    const f=fixture({failAdd:true});
    await f.run();
    assert.equal(f.last().observed,'error');
    assert.ok(f.row.claimed_at);
    await f.run();
    assert.equal(f.last().observed,'installed');
    assert.equal(f.mutations().length,1);
    f.peers.delete(peer);
    await f.run();
    assert.equal(f.last().observed,'installed');
    assert.equal(f.mutations().length,2);
});

test('Revoga somente peer próprio exato e preserva terceiros',async()=>{
    const f=fixture({claimed:true,desired:'absent',existing:[[peer,[host+'/32']],[legacy,['10.10.0.5/32']]]});
    await f.run();
    assert.equal(f.last().observed,'absent');
    assert.equal(f.peers.has(peer),false);
    assert.equal(f.peers.has(legacy),true);
    await f.run();
    assert.equal(f.mutations().length,1);
    for(const cfg of [{claimed:false,existing:[[peer,[host+'/32']]]},{claimed:true,existing:[[peer,['10.10.0.0/24']]]}]){
        const g=fixture({...cfg,desired:'absent'});
        await g.run();
        assert.equal(g.last().observed,'conflict');
        assert.equal(g.mutations().length,0);
    }
});

test('Pool desabilitado não instala e revogação durante claim impede criação',async()=>{
    const f=fixture({enabled:false});
    await f.run();
    assert.equal(f.last().observed,'blocked');
    assert.equal(f.mutations().length,0);
    const g=fixture();
    const claim=g.repo.claim;
    g.repo.claim=async()=>{await claim();g.row.desired_state='absent';return true;};
    await g.run();
    assert.equal(g.mutations().length,0);
});

test('Lock global ocupado não executa; perda da sessão interrompe ciclo',async()=>{
    function pool(acquired){
        const client=new EventEmitter();
        client.query=async()=>({rows:[{acquired}]});
        client.release=discard=>{client.discarded=discard;};
        return {client,connect:async()=>client};
    }
    const p=pool(false);
    assert.deepEqual(await withAgentLock(p,()=>assert.fail('ocupado')),{busy:true});
    assert.equal(p.client.discarded,true);
    const q=pool(true);
    await assert.rejects(withAgentLock(q,async(repo,check)=>{
        q.client.emit('error',new Error('disconnected'));
        check();
    }),{code:'AGENT_LOCK_LOST'});
    assert.equal(q.client.discarded,true);
});
