'use strict';
const {id}=require('../recipientVault');
const LABELS=Object.freeze({equipment_unreachable:'Equipamento inacessível',equipment_auth_error:'Falha de autenticação',
 equipment_tls_error:'Falha TLS',equipment_api_error:'Falha na API de monitoramento',link_interface_down:'Interface indisponível',
 link_internet_down:'Falha de conectividade do link',link_packet_loss:'Perda de pacotes',link_high_latency:'Latência elevada',
 wan_failover:'Failover WAN',wan_failback:'Failback WAN',wan_all_links_unavailable:'Links WAN indisponíveis',
 wan_connectivity_restored:'Conectividade WAN restabelecida'});
function count(v){if(!Number.isSafeInteger(v)||v<0)throw Error('Invalid digest count');return v;}
function date(v){if(typeof v!=='string'||!Number.isFinite(Date.parse(v)))throw Error('Invalid digest timestamp');return new Date(v).toISOString();}
const escape=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function formatDigest(snapshot){
 if(!snapshot||!Array.isArray(snapshot.groups)||snapshot.groups.length>50000)throw Error('Invalid digest snapshot');
 const from=date(snapshot.from),to=date(snapshot.to);
 if(Date.parse(to)<=Date.parse(from))throw Error('Invalid digest window');
 const lines=['Período (UTC): '+from+' até '+to,
  ...(snapshot.coverage==='recorded_events_only'?['Cobertura: incidentes registrados e contabilizados; não comprova monitoramento contínuo.']:[]),
  'Equipamentos afetados: '+count(snapshot.affectedEquipmentCount),
  'Aberturas: '+count(snapshot.opened)+' | Resoluções: '+count(snapshot.resolved)+
  ' | Em andamento ao fim: '+count(snapshot.ongoing)+' | Transições WAN: '+count(snapshot.transitions)];
 for(const g of snapshot.groups.slice(0,100)){
  id(g.equipmentId,'equipmentId');if(g.interfaceId!==null)id(g.interfaceId,'interfaceId');
  if(!Object.hasOwn(LABELS,g.eventType)||!['info','warning','critical'].includes(g.severity))throw Error('Invalid digest group');
  lines.push('Equipamento #'+g.equipmentId+(g.interfaceId===null?'':' / Interface #'+g.interfaceId)+' — '+LABELS[g.eventType]+
   ': '+count(g.opened)+' abertura(s), '+count(g.resolved)+' resolução(ões), '+count(g.ongoing)+' pendente(s), '+
   count(g.transitions)+' transição(ões); '+Math.round(count(g.incidentMs)/60000)+' min de incidentes.');
 }
 if(snapshot.groups.length>100)lines.push('Mais '+(snapshot.groups.length-100)+' grupos no total acima. Consulte o histórico no aplicativo.');
 if(!snapshot.groups.length)lines.push('Nenhum incidente elegível registrado neste período.');
 lines.push('Duração acumulada de incidentes não representa disponibilidade da rede. Falha de gerenciamento não comprova queda de internet.');
 const title='Resumo diário de monitoramento';
 return {subject:'MikroTik Manager - '+title,text:['MikroTik Manager',title,...lines].join('\n'),
 html:'<!doctype html><html lang="pt-BR"><body style="font-family:Arial,sans-serif;color:#111827"><div style="max-width:680px;margin:auto">'+
 '<h1 style="background:#111827;color:white;padding:20px">MikroTik Manager</h1><h2>'+title+'</h2>'+
 lines.map(x=>'<p>'+escape(x)+'</p>').join('')+'</div></body></html>'};
}
module.exports={formatDigest};
