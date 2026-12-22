'use strict';
const net = require('node:net');
const { inspectProbePolicy } = require('./wanProbePolicy');
const {restFlag,LAB_FLAG_PROFILE}=require('./wanRestFlags');
const distance = value => typeof value === 'number' && Number.isSafeInteger(value) ? value :
    typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : null;
const unknown = reason => ({status:'unknown',reason,pathVerified:false});
const rowsValid = rows => Array.isArray(rows) && rows.every(row => row &&
    typeof row === 'object' && !Array.isArray(row));
const targets = ['8.8.8.8/32','1.1.1.1/32'];

// No inference that a missing boolean means false. Real REST schemas must be
// confirmed in the lab before relaxing this deliberately strict projection.
// scopeSupported is supplied only by an independently reviewed scope check.
function normalizePolicy({links,tables,rules,routes,mangle,scopeSupported,restFlagProfile=null} = {}) {
    const flag=(row,key)=>restFlag(row,key,restFlagProfile);
    if (![links,tables,rules,routes,mangle].every(rowsValid) || links.length !== 2)
        return unknown('invalid_rest_snapshot');
    if (mangle.some(r=>typeof r.action!=='string'||!r.action||flag(r,'disabled')===null))
        return unknown('ambiguous_mangle');
    // Reject all enabled Mangle rules in the initial profile, not just mark-routing.
    const routingMarks=mangle.filter(r=>flag(r,'disabled')!==true).length;
    const projectedLinks=[];
    for(const link of links) {
        if (!net.isIPv4(link.sourceAddress)||typeof link.name!=='string'||!link.name)
            return unknown('invalid_source');
        const matching=rules.filter(r=>r['src-address']===link.sourceAddress+'/32' &&
            targets.includes(r['dst-address']));
        const names=new Set(matching.map(r=>r.table));
        if(names.size!==1||matching.length!==2) return unknown('ambiguous_rule_binding');
        const table=matching[0].table;
        const defaults=routes.filter(r=>r['routing-table']===table &&
            r['dst-address']==='0.0.0.0/0' && flag(r,'active')===true &&
            flag(r,'blackhole')===false);
        if(defaults.length!==1||!net.isIPv4(defaults[0].gateway))
            return unknown('ambiguous_gateway');
        projectedLinks.push({name:link.name,sourceAddress:link.sourceAddress,table,gateway:defaults[0].gateway});
    }
    // Retain every rule, including disabled and unexpected rules.
    const allowed=new Set(['.id','src-address','dst-address','interface','routing-mark',
        'min-prefix','action','table','disabled','inactive','dynamic']);
    const projectedRules=rules.map(r=>({
        source:r['src-address'],destination:r['dst-address'],table:r.table,action:r.action,
        disabled:flag(r,'disabled'),inactive:flag(r,'inactive'),
        extraSelectors:Object.keys(r).some(k=>!allowed.has(k))||
            ['interface','routing-mark','min-prefix'].some(k=>r[k]!==undefined&&r[k]!=='')||
            flag(r,'dynamic')!==false
    }));
    if(routes.some(r=>typeof r['routing-table']!=='string'||typeof r['dst-address']!=='string'))
        return unknown('incomplete_route_scope');
    return inspectProbePolicy({
        links:projectedLinks,scopeSupported,routingMarks,
        tables:tables.map(t=>({name:t.name,fib:flag(t,'fib'),disabled:flag(t,'disabled'),invalid:flag(t,'invalid')})),
        rules:projectedRules,
        routes:routes.map(r=>({table:r['routing-table'],destination:r['dst-address'],
            disabled:flag(r,'disabled'),ecmp:flag(r,'ecmp'),active:flag(r,'active'),distance:distance(r.distance),
            kind:flag(r,'blackhole')===true?'blackhole':
                flag(r,'blackhole')===false &&
                (!Object.hasOwn(r,'unreachable')||flag(r,'unreachable')===false) &&
                (!Object.hasOwn(r,'prohibit')||flag(r,'prohibit')===false) &&
                (r.type==='unicast'||(restFlagProfile===LAB_FLAG_PROFILE &&
                  r.type===undefined && net.isIPv4(r.gateway)))?'unicast':null,
            gateway:r.gateway,immediateGateway:r['immediate-gw']}))
    });
}

// Optional diagnostic collection. A failed read must not change equipment
// availability or cause an internet outage event.
async function discoverProbePolicy(client, links, {scopeSupported=false,routes:observedRoutes,restFlagProfile=null}={}) {
    try {
        const tables=await client.getRoutingTables();
        const rules=await client.getRoutingRules();
        const routes=observedRoutes ?? await client.getRoutes();
        const mangle=await client.getMangleActions();
        return normalizePolicy({links,tables,rules,routes,mangle,scopeSupported,restFlagProfile});
    } catch {
        return unknown('policy_read_failed');
    }
}
module.exports={normalizePolicy,discoverProbePolicy};
