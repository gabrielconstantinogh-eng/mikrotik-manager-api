'use strict';
const {id}=require('../recipientVault');
const {challengeDigest}=require('../recipientProofService');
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
const LEVELS={info:'Informação',warning:'Atenção',critical:'Crítico'};
const ACTIONS={opened:'Incidente detectado',resolved:'Incidente resolvido',occurred:'Transição registrada'};
const POINT=new Set(['wan_failover','wan_failback','wan_connectivity_restored']);
function escapeHtml(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function render({subject,title,lines,color}){
 const text=['MikroTik Manager',title,'',...lines,'','Mensagem automática.'].join('\n');
 const html='<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#111827">'+
 '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px">'+
 '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff">'+
 '<tr><td style="background:#111827;color:#fff;padding:24px;font-size:22px;font-weight:bold">MikroTik Manager</td></tr>'+
 '<tr><td style="padding:24px"><h2 style="color:'+color+'">'+escapeHtml(title)+'</h2>'+
 lines.map(line=>'<p style="line-height:1.6;overflow-wrap:anywhere">'+escapeHtml(line)+'</p>').join('')+
 '</td></tr><tr><td style="padding:16px;background:#f8fafc;color:#64748b;font-size:12px">Mensagem automática · MikroTik Manager</td></tr>'+
 '</table></td></tr></table></body></html>';
 return Object.freeze({subject,text,html});
}
function formatEmailConfirmation({challenge}={}){
 challengeDigest(challenge);
 return render({subject:'MikroTik Manager - confirme seu e-mail',title:'Confirme seu endereço de e-mail',color:'#2563eb',
  lines:['Se você solicitou a vinculação, copie o código abaixo no MikroTik Manager.',
   challenge,'Válido por até 10 minutos. Não compartilhe o código.',
   'Se não solicitou, ignore esta mensagem. A confirmação não habilita alertas automaticamente.']});
}
function formatEmailNotification({eventId,equipmentId,eventType,eventAction,severity,occurredAt,interfaceId=null,startedAt}={}){
 id(eventId,'eventId');id(equipmentId,'equipmentId');
 if(interfaceId!==null)id(interfaceId,'interfaceId');
 if(!Object.hasOwn(LABELS,eventType)||!Object.hasOwn(LEVELS,severity)||
    !Object.hasOwn(ACTIONS,eventAction)||POINT.has(eventType)!==(eventAction==='occurred'))
  throw Error('Unsupported email event');
 if(!(occurredAt instanceof Date)&&typeof occurredAt!=='string')throw Error('Invalid event time');
 const date=new Date(occurredAt);
 if(!Number.isFinite(date.getTime()))throw Error('Invalid event time');
 const lines=[LABELS[eventType],'Equipamento: #'+equipmentId,
  ...(interfaceId===null?[]:['Interface: #'+interfaceId]),'Evento: #'+eventId,
  'Gravidade: '+LEVELS[severity],'Horário (UTC): '+date.toISOString()];
 if(eventAction==='resolved'&&startedAt!==undefined){
  if(!(startedAt instanceof Date)&&typeof startedAt!=='string')throw Error('Invalid start time');
  const start=new Date(startedAt).getTime();
  if(!Number.isFinite(start)||start>date.getTime())throw Error('Invalid start time');
  const seconds=Math.floor((date.getTime()-start)/1000);
  lines.push('Duração: '+Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'min '+seconds%60+'s');
 }
 if(eventType.startsWith('equipment_'))lines.push('Falha de gerenciamento não comprova queda de internet.');
 return render({subject:'MikroTik Manager - '+ACTIONS[eventAction]+' - Equipamento #'+equipmentId,
  title:ACTIONS[eventAction],lines,color:eventAction==='resolved'?'#15803d':severity==='critical'?'#b91c1c':'#92400e'});
}
module.exports={formatEmailConfirmation,formatEmailNotification};
