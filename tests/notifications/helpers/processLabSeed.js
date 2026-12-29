'use strict';
// Emit SQL containing only synthetic test data, piped into disposable psql.
const {createRecipientVault}=require('../../../src/modules/notifications/recipientVault');
const vault=createRecipientVault({encryptionKey:Buffer.alloc(32,17),lookupKey:Buffer.alloc(32,23)});
const hex=b=>"decode('"+b.toString('hex')+"','hex')";
console.log(`BEGIN;
DO $guard$ BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR EXISTS(SELECT 1 FROM public.notification_outbox) THEN RAISE EXCEPTION 'Invalid process lab seed'; END IF;
END $guard$;
INSERT INTO public.users(id,username,password_hash) OVERRIDING SYSTEM VALUE VALUES(900001,'process-lab-fixture','fixture');
INSERT INTO public.equipments(id,name,host,username) OVERRIDING SYSTEM VALUE VALUES(900001,'process-lab-fixture','192.0.2.91','fixture');
INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag) VALUES(900001,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
`);
for(const [channel,destination] of [['telegram','123'],['email','fixture@example.org']]){
 const v=vault.seal({userId:'900001',channel,destination});
 console.log("INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at) VALUES(900001,'"+channel+"','"+v.destinationLookup+"',"+hex(v.destinationCiphertext)+","+hex(v.destinationNonce)+","+hex(v.destinationTag)+",'verified',true,clock_timestamp());");
}
console.log(`INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) SELECT id,900001 FROM public.notification_recipients WHERE user_id=900001;
INSERT INTO public.notification_email_preferences(recipient_id,urgent_enabled,digest_enabled,window_start_at,next_due_at,next_local_date,timezone,local_time)
 SELECT id,true,true,statement_timestamp()-interval '1 hour',statement_timestamp()-interval '1 minute',current_date,'UTC','18:00'
 FROM public.notification_recipients WHERE user_id=900001 AND channel='email';
UPDATE public.notification_runtime_control SET capture_enabled=true;
COMMIT;`);
