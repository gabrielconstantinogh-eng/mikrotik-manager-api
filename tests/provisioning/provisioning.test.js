const { test } = require('node:test');
const assert = require('node:assert/strict');
const { issueToken, hashToken, validateRequest, validateId, validatePage, validatePublicKey } =
    require('../../src/modules/provisioning/provisioningValidation');
const { createProvisioningService } = require('../../src/modules/provisioning/provisioningService');

test('Token aleatório de 256 bits, hash SHA-256 e representação canônica', () => {
    const a = issueToken(), b = issueToken();
    assert.notEqual(a.token, b.token);
    assert.equal(a.token.length, 43);
    assert.equal(a.hash.length, 32);
    assert.deepEqual(hashToken(a.token), a.hash);
    assert.throws(() => hashToken(a.token + '='));
    assert.throws(() => hashToken('x'.repeat(43)));
});

test('Validação de metadados, IDs e limites de paginação', () => {
    assert.deepEqual(validateRequest({ name:' Lab ' }), { name:'Lab', description:'' });
    for (const body of [{name:''},{name:'x',host:'10.10.0.5'},{name:'x',description:'a'.repeat(2001)},{name:'x\n'}])
        assert.throws(() => validateRequest(body));
    assert.equal(validateId('9223372036854775807'),'9223372036854775807');
    for (const value of ['0','01','9223372036854775808','1;SELECT',1]) assert.throws(() => validateId(value));
    assert.deepEqual(validatePage(),{limit:50,offset:0});
    for (const value of [{limit:101},{offset:-1},{offset:10001}]) assert.throws(() => validatePage(value));
});

test('Chave pública WireGuard canônica; nenhum material privado é aceito como campo', () => {
    const key = Buffer.alloc(32, 1).toString('base64');
    assert.equal(validatePublicKey(key),key);
    for (const value of [Buffer.alloc(32).toString('base64'),key.slice(0,-1),key+'=', 'bad', null])
        assert.throws(() => validatePublicKey(value));
});

function fixture({ address = '10.10.0.4', failAudit = false, noUpdate = false } = {}) {
    const calls = [];
    let released = false;
    const row = { id:'1', address, state:'reserved', status:'reserved' };
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('SELECT host(p.address)')) return {rows:address ? [{address}] : []};
        if (sql.includes('INSERT INTO provisioning_reservations')) return {rows:[row]};
        if (sql.includes("SET state = 'cancelled'")) return {rows:noUpdate?[]:[{...row,state:'cancelled'}]};
        if (sql.includes("SET state = 'key_received'")) return {rows:noUpdate?[]:[{...row,state:'key_received'}]};
        if (sql.includes('INSERT INTO audit_logs') && failAudit) throw new Error('audit failure');
        if (sql.includes('FROM provisioning_reservations') && sql.includes('ORDER BY id DESC'))
            return {rows:[row,row]};
        if (sql.includes('FROM provisioning_reservations WHERE id')) return {rows:[row]};
        return {rows:[]};
    };
    const pool = {query,connect:async()=>({query,release(){released=true;}})};
    return {calls,service:createProvisioningService(pool),released:()=>released};
}
const actor = {userId:'42',ipAddress:'127.0.0.1'};

test('Reserva bloqueia CRUD concorrente, persiste somente hash, audita e confirma transação', async () => {
    const f = fixture();
    const result = await f.service.reserve({name:'Lab'},actor);
    const inserted = f.calls.find(call=>call.sql.includes('INSERT INTO provisioning_reservations'));
    assert.deepEqual(inserted.params[4],hashToken(result.activation_token));
    assert.equal(inserted.params[5],30);
    assert.ok(f.calls.some(call=>call.sql.includes('LOCK TABLE equipments')));
    assert.ok(!JSON.stringify(f.calls).includes(result.activation_token));
    assert.equal(f.calls.at(-1).sql,'COMMIT');
    assert.ok(f.released());
});

test('Pool vazio não reserva endereço e falha de auditoria desfaz transação', async () => {
    for (const f of [fixture({address:null}),fixture({failAudit:true})]) {
        await assert.rejects(f.service.reserve({name:'Lab'},actor));
        assert.equal(f.calls.at(-1).sql,'ROLLBACK');
        assert.ok(f.released());
    }
});

test('Consulta paginada não seleciona token ou chave e cancelamento é restrito a reserved', async () => {
    const f=fixture();
    assert.equal((await f.service.list({limit:1})).pagination.has_more,true);
    assert.equal((await f.service.get('1')).id,'1');
    assert.equal((await f.service.cancel('1',actor)).state,'cancelled');
    const reads=f.calls.filter(c=>c.sql.includes('SELECT')&&c.sql.includes('FROM provisioning_reservations'));
    assert.ok(reads.every(c=>!c.sql.includes('token_hash')&&!c.sql.includes('public_key')));
    const cancel=f.calls.find(c=>c.sql.includes("SET state = 'cancelled'"));
    assert.match(cancel.sql,/WHERE id = \$1 AND state = 'reserved'/);
    await assert.rejects(fixture({noUpdate:true}).service.cancel('1',actor),{code:'PROVISIONING_NOT_CANCELLABLE'});
});

test('Contrato interno consome token atomicamente, verifica prazo e rejeita replay', async () => {
    const f=fixture();
    const {token}=issueToken();
    const publicKey=Buffer.alloc(32,2).toString('base64');
    assert.equal((await f.service.acceptActivation({id:'1',token,publicKey})).state,'key_received');
    const update=f.calls.find(c=>c.sql.includes("SET state = 'key_received'"));
    assert.deepEqual(update.params,['1',hashToken(token),publicKey]);
    assert.match(update.sql,/token_expires_at > clock_timestamp\(\)/);
    assert.match(update.sql,/token_hash = NULL/);
    assert.ok(!JSON.stringify(f.calls).includes(token));
    await assert.rejects(fixture({noUpdate:true}).service.acceptActivation({id:'1',token,publicKey}),{code:'PROVISIONING_ACTIVATION_REJECTED'});
});
