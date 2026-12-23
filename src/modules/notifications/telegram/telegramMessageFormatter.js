'use strict';
const {id}=require('../recipientVault');
const LABELS=Object.freeze({
 equipment_unreachable:'Equipamento inacessível pelo monitoramento',
 equipment_auth_error:'Falha de autenticação do monitoramento',
 equipment_tls_error:'Falha TLS do monitoramento',
 equipment_api_error:'Falha na API de monitoramento',
 link_interface_down:'Interface de rede indisponível',
 link_internet_down:'Falha de conectividade do link',
 link_packet_loss:'Perda de pacotes no link',
 link_high_latency:'Latência elevada no link',
 wan_failover:'Transição de failover WAN',
 wan_failback:'Transição de failback WAN',
 wan_all_links_unavailable:'Links WAN indisponíveis',
 wan_connectivity_restored:'Conectividade WAN restabelecida'
});
const POINT=new Set(['wan_failover','wan_failback','wan_connectivity_restored']);
const LEVELS=Object.freeze({info:'Informação',warning:'Atenção',critical:'Crítico'});
const ACTIONS=Object.freeze({opened:'🔴 Incidente detectado',resolved:'🟢 Incidente resolvido',occurred:'🔄 Transição registrada'});

// Only a whitelisted projection of trusted persisted data is rendered.
// Never interpolate event.message, event.details, IPs or credentials.
function formatTelegramNotification({eventId,equipmentId,eventType,eventAction,
 severity,occurredAt,interfaceId=null}={}){
 id(eventId,'eventId');id(equipmentId,'equipmentId');
 if(interfaceId!==null)id(interfaceId,'interfaceId');
 if(!Object.hasOwn(LABELS,eventType)||!Object.hasOwn(LEVELS,severity)||
    !Object.hasOwn(ACTIONS,eventAction)||
    (POINT.has(eventType)!==(eventAction==='occurred')))
  throw Error('Unsupported notification event');
 if(!(occurredAt instanceof Date)&&typeof occurredAt!=='string')
  throw Error('Invalid event timestamp');
 const date=new Date(occurredAt);
 if(!Number.isFinite(date.getTime()))throw Error('Invalid event timestamp');
 return [
  'MikroTik Manager', '', ACTIONS[eventAction], LABELS[eventType], '',
  'Equipamento: #'+equipmentId,
  ...(interfaceId===null?[]:['Interface: #'+interfaceId]),
  'Evento: #'+eventId,
  'Gravidade: '+LEVELS[severity],
  'Horário (UTC): '+date.toISOString(),
  ...(eventType.startsWith('equipment_')?
    ['','Falha de gerenciamento não comprova queda de internet.']:[])
 ].join('\n');
}
module.exports={formatTelegramNotification};
