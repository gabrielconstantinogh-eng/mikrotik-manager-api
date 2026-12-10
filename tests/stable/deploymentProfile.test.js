'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { deploymentProfile, profileAddress } = require('../../src/config/deploymentProfile');

test('deployment profiles are explicit and immutable', () => {
    for (const value of [undefined, null, '', 'production', 'constructor', '__proto__', 'LAB'])
        assert.throws(() => deploymentProfile(value));
    for (const name of ['lab','primary'])
        assert.ok(Object.isFrozen(deploymentProfile(name)));
});

test('all environment isolation boundaries differ', () => {
    const lab=deploymentProfile('lab'), primary=deploymentProfile('primary');
    for (const field of ['database','dbPort','namespace','hub','source','prefix','udpPort',
        'namespaceHandle','brokerSocket','guardSocket','transportRole'])
        assert.notEqual(lab[field],primary[field],field);
    assert.equal(lab.database,'mkm_routeros_lab');
    assert.equal(lab.source,'10.10.0.1');
    assert.equal(lab.udpPort,51821);
});

test('addresses must be canonical and inside the selected pool', () => {
    for (const name of ['lab','primary']) {
        const p=deploymentProfile(name);
        for (const suffix of ['4','254'])
            assert.equal(profileAddress(name,p.prefix+suffix),p.prefix+suffix);
        for (const suffix of ['0','1','2','3','04','255','256','4/32','4 ','4.1','-4'])
            assert.throws(() => profileAddress(name,p.prefix+suffix));
        const other=deploymentProfile(name==='lab'?'primary':'lab');
        assert.throws(() => profileAddress(name,other.prefix+'4'));
    }
});
