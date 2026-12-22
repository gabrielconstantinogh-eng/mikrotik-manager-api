-- PostgreSQL 16 disposable primary database ONLY.
BEGIN;
DO $test$
DECLARE u bigint; eq bigint; ev bigint; r bigint; job bigint;
BEGIN
 IF current_database()<>'mikrotik_manager' OR
  NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected recipient rehearsal context'; END IF;
 IF has_table_privilege('mikrotik_manager','public.notification_recipients',
    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_table_privilege('mikrotik_manager','public.notification_recipient_proofs',
    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_sequence_privilege('mikrotik_manager',
    'public.notification_recipients_id_seq','USAGE,SELECT,UPDATE')
 THEN RAISE EXCEPTION 'Application access to recipient vault'; END IF;

 INSERT INTO public.users(username,password_hash)
 VALUES('recipient-fixture','not-a-real-hash') RETURNING id INTO u;
 INSERT INTO public.notification_recipients
  (user_id,channel,destination_lookup,destination_ciphertext,
   destination_nonce,destination_tag)
 VALUES(u,'email',repeat('a',64),decode('010203','hex'),
  decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'))
 RETURNING id INTO r;
 IF NOT EXISTS(SELECT 1 FROM public.notification_recipients
  WHERE id=r AND status='pending' AND NOT enabled AND verified_at IS NULL)
 THEN RAISE EXCEPTION 'Pending binding was active'; END IF;

 INSERT INTO public.notification_recipient_proofs
 (recipient_id,challenge_hash,expires_at)
 VALUES(r,repeat('b',64),statement_timestamp()+interval '10 minutes');

 BEGIN
  UPDATE public.notification_recipients SET enabled=TRUE WHERE id=r;
  RAISE EXCEPTION 'Unverified recipient enabled';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE public.notification_recipients SET status='verified' WHERE id=r;
  RAISE EXCEPTION 'Verification without evidence accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE public.notification_recipients SET destination_nonce=decode('aa','hex')
   WHERE id=r;
  RAISE EXCEPTION 'Malformed encrypted nonce accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE public.notification_recipients SET destination_lookup='plain@example.org'
   WHERE id=r;
  RAISE EXCEPTION 'Plaintext recipient lookup accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO public.notification_recipients(user_id,channel,
   destination_lookup,destination_ciphertext,destination_nonce,destination_tag)
  VALUES(u,'email',repeat('a',64),decode('01','hex'),
   decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
  RAISE EXCEPTION 'Duplicate recipient accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  INSERT INTO public.notification_recipient_proofs(
   recipient_id,challenge_hash,expires_at)
  VALUES(r,repeat('c',64),statement_timestamp()+interval '10 minutes');
  RAISE EXCEPTION 'Multiple simultaneous proofs accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;

 -- Simulate future external proof ONLY as schema fixture; no application
 -- endpoint or provider proof acceptance exists yet.
 UPDATE public.notification_recipient_proofs
  SET consumed_at=statement_timestamp() WHERE recipient_id=r;
 UPDATE public.notification_recipients
  SET status='verified',verified_at=statement_timestamp(),
      enabled=TRUE WHERE id=r;

 INSERT INTO public.equipments(name,host,username)
 VALUES('Recipient fixture','192.0.2.43','fixture') RETURNING id INTO eq;
 INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message,
    started_at,resolved_at)
 VALUES(eq,'equipment_unreachable','critical','Fixture',
    statement_timestamp(),statement_timestamp())
 RETURNING id INTO ev;
 INSERT INTO public.notification_outbox
   (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(ev,'resolved','email',r::text,repeat('d',64),
   statement_timestamp()+interval '1 day') RETURNING id INTO job;

 BEGIN
  INSERT INTO public.notification_outbox
   (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
  VALUES(ev,'resolved','telegram',r::text,repeat('f',64),
   statement_timestamp()+interval '1 day');
  RAISE EXCEPTION 'Cross-channel recipient accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;

 BEGIN
  INSERT INTO public.notification_outbox
   (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
  VALUES(ev,'resolved','email','999999999999',repeat('e',64),
   statement_timestamp()+interval '1 day');
  RAISE EXCEPTION 'Nonexistent recipient allowed';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  DELETE FROM public.notification_recipients WHERE id=r;
  RAISE EXCEPTION 'Recipient deleted while delivery depends on it';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;

 UPDATE public.notification_outbox SET
  status='cancelled',lease_token=NULL,lease_until=NULL
  WHERE id=job;
 UPDATE public.notification_recipients SET
  status='revoked',enabled=FALSE,revoked_at=statement_timestamp() WHERE id=r;
 BEGIN
  UPDATE public.notification_recipients SET enabled=TRUE WHERE id=r;
  RAISE EXCEPTION 'Revoked recipient reactivated';
 EXCEPTION WHEN check_violation THEN NULL; END;

 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations
  WHERE version='042_notification_recipient_bindings.sql')
 THEN RAISE EXCEPTION 'Recipient migration unregistered'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_RECIPIENTS_ACL_OK
