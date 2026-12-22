'use strict';
// Conservative candidate policy validation; NOT proof of packet isolation.
// Input is a projected, typed snapshot. Raw REST normalization is a separate boundary.
const net = require('node:net');
const TARGETS = ['8.8.8.8', '1.1.1.1'];
function inspectProbePolicy({links, tables, rules, routes, routingMarks, scopeSupported} = {}) {
    const unknown = reason => ({status:'unknown', reason, pathVerified:false});
    if (scopeSupported !== true || routingMarks !== 0) return unknown('unsupported_policy_scope');
    if (![links,tables,rules,routes].every(Array.isArray) || links.length !== 2 ||
        [links,tables,rules,routes].some(rows=>rows.some(row=>!row || typeof row!=='object'))) return unknown('invalid_snapshot');
    if (links.some(l=>typeof l.name!=='string'||!l.name||net.isIPv4(l.sourceAddress)!==true||
        typeof l.table!=='string'||!l.table||l.table==='main'||!net.isIPv4(l.gateway))) return unknown('invalid_link');
    for (const key of ['name','sourceAddress','table','gateway']) {
        if (new Set(links.map(l=>l[key])).size!==2) return unknown('ambiguous_links');
    }
    // For the first profile, reject all rules other than the four exact bindings.
    // Extra rules, including disabled ones, require separate review.
    if (rules.length!==4) return unknown('unexpected_rules');
    for (const l of links) {
        const table=tables.filter(t=>t.name===l.table);
        if(table.length!==1||table[0].fib!==true||table[0].disabled!==false||table[0].invalid!==false)
            return unknown('table_not_ready');
        for(const target of TARGETS) {
            const matches=rules.filter(r=>r.source===l.sourceAddress+'/32'&&r.destination===target+'/32'&&
                r.table===l.table&&r.action==='lookup-only-in-table'&&r.disabled===false&&r.inactive===false&&
                r.extraSelectors===false);
            if(matches.length!==1) return unknown('missing_exact_rule');
        }
        const dedicated=routes.filter(r=>r.table===l.table);
        if(dedicated.length!==2||dedicated.some(r=>r.destination!=='0.0.0.0/0'||r.disabled!==false||
            r.ecmp!==false)) return unknown('unexpected_probe_routes');
        const unicast=dedicated.filter(r=>r.kind==='unicast'&&r.active===true&&r.distance===1&&
            r.gateway===l.gateway&&r.immediateGateway===l.gateway+'%'+l.name);
        const blackhole=dedicated.filter(r=>r.kind==='blackhole'&&r.active===false&&r.distance===254);
        if(unicast.length!==1||blackhole.length!==1) return unknown('route_not_ready');
    }
    return {status:'candidate',reason:null,pathVerified:false};
}
module.exports={inspectProbePolicy};
