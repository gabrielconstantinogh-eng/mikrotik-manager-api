const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createMaintenanceSsh,validateKnownHosts,buildIdentityArgs,assertNamespace,loadSshFiles}=require('../../src/modules/maintenance/maintenanceSsh');
const {execFileSync}=require('node:child_process');
const blob=Buffer.concat([Buffer.from([0,0,0,7]),Buffer.from('ssh-rsa'),Buffer.alloc(260,7)]);
const pin='SHA256:'+createHash('sha256').update(blob).digest('base64').replace(/=+$/,'');
const host='10.10.0.4',line=host+' ssh-rsa '+blob.toString('base64')+'\n';
const row={reservation_id:'1',equipment_id:'2',host,host_fingerprint:pin};
const files={identity:'/etc/mkm/keys/1/id_ed25519',knownHosts:'/etc/mkm/keys/1/known_hosts'};
function fixture({rows=[row,row],stdout='LAB-MIKROTIK\r\n',sshError=false,namespaceError=false}={}){
    const calls=[];
    const pool={query:async(sql,args)=>{calls.push(['query',sql,args]);return {rows:[{result:rows.shift()}]};}};
    const service=createMaintenanceSsh(pool,{enabled:true,keyDirectory:'/etc/mkm/keys',checkNamespace:()=>{if(namespaceError)throw Error('namespace');},loadFiles:(root,id,h,p)=>{calls.push(['files',root,id,h,p]);return files;},run:async(bin,args,options)=>{calls.push(['ssh',bin,args,options]);if(sshError)throw Error('secret details');return {stdout};}});
    return {calls,service};
}
test('Disabled e namespace incorreto nao consultam banco nem abrem SSH',async()=>{
    assert.deepEqual(await createMaintenanceSsh(null).probe('1'),{status:'disabled'});
    const {calls,service}=fixture({namespaceError:true});await assert.rejects(service.probe('1'),/namespace/);assert.equal(calls.length,0);
});
test('Alvo ausente, ID divergente e IP fora da faixa nao abrem SSH',async()=>{
    for(const candidate of [null,{...row,reservation_id:'9'},{...row,host:'10.10.0.2'},{...row,host:'10.10.0.4;id'},{...row,host_fingerprint:'x'}]){
        const {calls,service}=fixture({rows:[candidate]});
        if(candidate===null)assert.deepEqual(await service.probe('1'),{status:'denied'});else await assert.rejects(service.probe('1'));
        assert.equal(calls.length,1);
    }
});
test('Pin vincula exatamente IP e blob RSA; sem hosts extras ou fallback',()=>{
    validateKnownHosts(line,host,pin);
    for(const input of [line+line,line.replace(host,'10.10.0.5'),line.replace('ssh-rsa','ssh-ed25519'),line.replace(host,host+',10.10.0.5'),'@cert-authority '+line])assert.throws(()=>validateKnownHosts(input,host,pin));
    assert.throws(()=>validateKnownHosts(line,host,'SHA256:'+'A'.repeat(43)),/SSH_PIN_MISMATCH/);
});
test('OpenSSH interpreta somente chave, pin estrito, origem e comando fixo',()=>{
    const args=buildIdentityArgs(host,files);
    const cfg=execFileSync('/usr/bin/ssh',['-G',...args],{encoding:'utf8'});
    for(const setting of ['user mkm-maintenance','hostname 10.10.0.4','port 22','batchmode yes','passwordauthentication no','kbdinteractiveauthentication no','identitiesonly yes','bindaddress 10.10.0.1'])assert.ok(cfg.split('\n').includes(setting),setting);
    assert.match(cfg,/^stricthostkeychecking (true|yes)$/m);
    assert.equal(args.at(-1),':put [/system identity get name]');
    assert.ok(args.includes('ClearAllForwardings=yes'));
    assert.throws(()=>buildIdentityArgs(host,{...files,identity:'/etc/../tmp/key'}));
});
test('Consulta autorizada usa execFile limitado e revalida alvo antes de sucesso',async()=>{
    const {calls,service}=fixture();assert.deepEqual(await service.probe('1'),{status:'ok',reservationId:'1'});
    assert.deepEqual(calls.map(c=>c[0]),['query','files','ssh','query']);
    assert.deepEqual(calls[0][2],['1']);assert.equal(calls[2][1],'/usr/bin/ssh');assert.equal(calls[2][3].timeout,12000);
    assert.equal(calls[2][3].maxBuffer,8192);assert.equal(calls[2][2].at(-1),':put [/system identity get name]');
});
test('Falha SSH, saida invalida e revogacao durante consulta nao viram sucesso',async()=>{
    await assert.rejects(fixture({sshError:true}).service.probe('1'),/MAINTENANCE_SSH_FAILED/);
    for(const stdout of ['','a\nb','x\x1b','x'.repeat(256)])await assert.rejects(fixture({stdout}).service.probe('1'),/INVALID_SSH_IDENTITY/);
    for(const changed of [null,{...row,host:'10.10.0.5'}])assert.deepEqual(await fixture({rows:[row,changed]}).service.probe('1'),{status:'denied'});
});
test('Namespace exige identidade do dispositivo e inode',()=>{
    assert.doesNotThrow(()=>assertNamespace(()=>({dev:1,ino:2})));
    assert.throws(()=>assertNamespace(p=>({dev:1,ino:p.includes('/proc/')?2:3})),/INVALID_NAMESPACE/);
});

test('Arquivos locais exigem dono root, permissoes restritas e ausencia de symlink',{skip:process.getuid()!==0},()=>{
    const fs=require('node:fs'),path=require('node:path');
    const root=fs.mkdtempSync('/root/mkm-maint-test.');
    try{
        const dir=path.join(root,'1');fs.mkdirSync(dir,{mode:0o750});
        const identity=path.join(dir,'id_ed25519'),knownHosts=path.join(dir,'known_hosts');
        fs.writeFileSync(identity,'fixture-not-private-key',{mode:0o440});fs.writeFileSync(knownHosts,line,{mode:0o440});
        assert.deepEqual(loadSshFiles(root,'1',host,pin),{identity,knownHosts});
        fs.chmodSync(identity,0o644);assert.throws(()=>loadSshFiles(root,'1',host,pin),/INSECURE_MAINTENANCE_FILE/);
        fs.chmodSync(identity,0o440);fs.chmodSync(dir,0o770);assert.throws(()=>loadSshFiles(root,'1',host,pin),/INSECURE_MAINTENANCE_DIRECTORY/);
        fs.chmodSync(dir,0o750);fs.unlinkSync(knownHosts);fs.symlinkSync(identity,knownHosts);
        assert.throws(()=>loadSshFiles(root,'1',host,pin),/INSECURE_MAINTENANCE_FILE/);
    }finally{fs.rmSync(root,{recursive:true,force:true});}
});
