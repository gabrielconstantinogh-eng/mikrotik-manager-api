'use strict';
const {id}=require('./recipientVault');

// Server-side only: authenticated actor must be the bound, active local user.
// Never accepts destinations, chat IDs, challenges or provider secrets.
async function changeRecipientState(client,{
 actorUserId,recipientId,operation
}={}){
 id(actorUserId,'actorUserId');id(recipientId,'recipientId');
 if(!['enable','disable','revoke'].includes(operation))
  throw Error('Invalid recipient operation');
 if(!client||typeof client.query!=='function')throw Error('Database required');
 await client.query('SAVEPOINT mkm_recipient_state_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_recipient_state_transaction_required');
 const result=await client.query(`
  UPDATE public.notification_recipients r SET
   enabled=CASE WHEN $3='enable' THEN TRUE ELSE FALSE END,
   status=CASE WHEN $3='revoke' THEN 'revoked' ELSE r.status END,
   revoked_at=CASE WHEN $3='revoke' THEN statement_timestamp()
     ELSE r.revoked_at END,
   updated_at=statement_timestamp()
  FROM public.users u
  WHERE r.id=$1::bigint AND r.user_id=$2::bigint
    AND u.id=r.user_id AND u.is_active=TRUE
    AND r.status=CASE WHEN $3='revoke'
      THEN r.status ELSE 'verified' END
    AND r.status<>'revoked'
  RETURNING r.id::text
 `,[recipientId,actorUserId,operation]);
 if(result.rowCount!==1)return {status:'not_authorized_or_unavailable'};
 if(operation!=='enable'){
  // Pending/leased items are cancelled atomically with opt-out. A delivery
  // already accepted externally before revocation cannot be unsent.
  await client.query(`
   UPDATE public.notification_outbox SET
    status='cancelled',lease_token=NULL,lease_until=NULL,
    updated_at=statement_timestamp()
   WHERE recipient_id=$1::bigint AND status IN ('queued','leased')
  `,[recipientId]);
 }
 if(operation==='revoke'){
  await client.query(`
   DELETE FROM public.notification_recipient_proofs
   WHERE recipient_id=$1::bigint
  `,[recipientId]);
 }
 await client.query(`
  INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
  VALUES($1::bigint,$2,'notification_recipient',$3::bigint,'{}'::jsonb)
 `,[actorUserId,'notifications.recipient.'+operation,recipientId]);
 return {status:operation==='revoke'?'revoked':'updated'};
}
module.exports={changeRecipientState};
