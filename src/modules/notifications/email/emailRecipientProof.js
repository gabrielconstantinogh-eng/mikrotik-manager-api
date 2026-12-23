'use strict';
const {id}=require('../recipientVault');
const {challengeDigest,confirmRecipientChallenge}=require('../recipientProofService');
// Internal authenticated caller only. Actor must own the pending email.
// Caller commits negative results too, preserving the failed attempt budget.
async function confirmEmailRecipient(client,{actorUserId,recipientId,challenge}={}){
 id(actorUserId,'actorUserId');id(recipientId,'recipientId');challengeDigest(challenge);
 if(!client||typeof client.query!=='function')throw Error('Database required');
 await client.query('SAVEPOINT mkm_email_proof_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_email_proof_transaction_required');
 const user=await client.query('SELECT id FROM public.users WHERE id=$1::bigint AND is_active=TRUE FOR SHARE',[actorUserId]);
 if(user.rows.length!==1)return {status:'not_verifiable'};
 const binding=await client.query(`
 SELECT id FROM public.notification_recipients
 WHERE id=$1::bigint AND user_id=$2::bigint AND channel='email' AND status='pending'
 FOR UPDATE
 `,[recipientId,actorUserId]);
 if(binding.rows.length!==1)return {status:'not_verifiable'};
 return confirmRecipientChallenge(client,{recipientId,channel:'email',challenge});
}
module.exports={confirmEmailRecipient};
