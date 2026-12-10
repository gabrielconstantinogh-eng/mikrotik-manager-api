\set ON_ERROR_STOP on
BEGIN;
INSERT INTO public.users(username,password_hash) VALUES('gateway-op','fixture'),('gateway-other','fixture');
INSERT INTO public.user_sessions(user_id,refresh_token_hash,expires_at)
 VALUES(1,'fixture-one',now()+interval '1 hour'),(1,'fixture-two',now()+interval '1 hour'),(2,'fixture-three',now()+interval '1 hour');
INSERT INTO public.provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5');
INSERT INTO public.provisioning_reservations(address,name,created_by,state,token_expires_at,public_key,key_received_at)
 VALUES('10.10.0.4','gateway-fixture',1,'key_received',now()+interval '30 minutes',repeat('A',43)||'=',now()),
 ('10.10.0.5','not-activated',1,'key_received',now()+interval '30 minutes',repeat('B',43)||'=',now());
INSERT INTO public.provisioning_wireguard_peers(reservation_id,desired_state,observed_state,claimed_at)
 VALUES(1,'present','installed',now()),(2,'present','installed',now());
INSERT INTO public.equipments(name,host,username,provisioning_reservation_id)
 VALUES('managed','10.10.0.4','managed',1),('legacy','192.0.2.10','legacy',NULL);
INSERT INTO public.provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
 VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),'01',repeat('P',100),now()-interval '1 day',now()+interval '89 days',1);
INSERT INTO public.provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by)
 VALUES(1,1,1,'fixture',now(),1);
DO $$ BEGIN
 IF public.mkm_gateway_issue(1,1,1,'winbox',decode(repeat('01',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'default allow'; END IF;
END $$;
INSERT INTO public.gateway_operators(user_id) VALUES(1),(2);
CREATE ROLE mkm_gateway_fixture_api NOLOGIN;
CREATE ROLE mkm_gateway_fixture_transport NOLOGIN;
CREATE ROLE mkm_gateway_transport NOLOGIN;
GRANT USAGE ON SCHEMA public TO mkm_gateway_fixture_api,mkm_gateway_fixture_transport;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea) TO mkm_gateway_fixture_api;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea),public.mkm_gateway_live(bigint),public.mkm_gateway_end(bigint,text),public.mkm_gateway_start_allowed() TO mkm_gateway_fixture_transport;
SET LOCAL ROLE mkm_gateway_fixture_api;
DO $$ DECLARE x jsonb; h bytea:=decode(repeat('01',32),'hex'); BEGIN
 IF public.mkm_gateway_issue(1,3,1,'winbox',h) IS NOT NULL
 OR public.mkm_gateway_issue(1,1,2,'winbox',h) IS NOT NULL
 OR public.mkm_gateway_issue(1,1,99,'winbox',h) IS NOT NULL
 OR public.mkm_gateway_issue(1,1,1,'http',h) IS NOT NULL
 OR public.mkm_gateway_issue(1,1,1,'ssh',h) IS NOT NULL
 OR public.mkm_gateway_issue(1,1,1,'winbox',decode('aa','hex')) IS NOT NULL THEN RAISE EXCEPTION 'invalid target/actor accepted'; END IF;
 x:=public.mkm_gateway_issue(1,1,1,'winbox',h);
 IF x IS NULL OR x->>'id'<>'1' OR x ? 'host' OR x ? 'ticket_hash' OR x ? 'sshFingerprint' THEN RAISE EXCEPTION 'issue contract'; END IF;
 BEGIN PERFORM public.mkm_gateway_claim(1,1,h); RAISE EXCEPTION 'API claimed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM 1 FROM public.gateway_sessions; RAISE EXCEPTION 'API reads table'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE mkm_gateway_fixture_transport;
DO $$ DECLARE x jsonb; h bytea:=decode(repeat('01',32),'hex'); BEGIN
 IF public.mkm_gateway_claim(1,2,h) IS NOT NULL OR public.mkm_gateway_claim(2,3,h) IS NOT NULL THEN RAISE EXCEPTION 'ticket transferred'; END IF;
 x:=public.mkm_gateway_claim(1,1,h);
 IF x IS NULL OR x->>'id'<>'1' OR x->>'host'<>'10.10.0.4' OR x->>'port'<>'8291'
 OR x->>'reservationId'<>'1' OR x->>'wgPublicKey' IS NULL THEN RAISE EXCEPTION 'wrong target'; END IF;
 IF public.mkm_gateway_claim(1,1,h) IS NOT NULL OR NOT public.mkm_gateway_live(1) THEN RAISE EXCEPTION 'replay or live failure'; END IF;
 BEGIN PERFORM public.mkm_gateway_issue(1,1,1,'winbox',h); RAISE EXCEPTION 'transport issued'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.mkm_gateway_start_allowed() THEN RAISE EXCEPTION 'startup over open session'; END IF;
 BEGIN PERFORM public.mkm_gateway_recover_offline(ARRAY[1::bigint],'BROKER_STOPPED_SOCKETS_CLOSED'); RAISE EXCEPTION 'transport recovered'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.gateway_sessions WHERE id=1 AND ticket_hash IS NOT NULL) THEN RAISE EXCEPTION 'hash retained'; END IF;
END $$;
INSERT INTO public.provisioning_maintenance_ssh(reservation_id,host_fingerprint) VALUES(1,'SHA256:'||repeat('A',43));
DO $$ DECLARE x jsonb; BEGIN
 x:=public.mkm_gateway_issue(1,1,1,'ssh',decode(repeat('02',32),'hex'));
 IF x IS NULL OR x->>'id'<>'2' OR x->>'sshFingerprint' IS DISTINCT FROM 'SHA256:'||repeat('A',43) OR x ? 'host' THEN RAISE EXCEPTION 'ssh issuance'; END IF;
 -- Preserve exact interval constraint using original timestamp.
 UPDATE public.gateway_sessions SET issued_at=issued_at-interval '61 seconds',ticket_expires_at=ticket_expires_at-interval '61 seconds' WHERE id=2;
 IF public.mkm_gateway_claim(1,1,decode(repeat('02',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'expired ticket accepted'; END IF;
 x:=public.mkm_gateway_issue(1,1,1,'ssh',decode(repeat('03',32),'hex'));
 IF x IS NULL THEN RAISE EXCEPTION 'ssh issue'; END IF;
 x:=public.mkm_gateway_claim(1,1,decode(repeat('03',32),'hex'));
 IF x IS NULL OR x->>'port'<>'22' OR x->>'sshFingerprint' IS DISTINCT FROM 'SHA256:'||repeat('A',43) THEN RAISE EXCEPTION 'ssh target'; END IF;
 UPDATE public.user_sessions SET revoked_at=clock_timestamp() WHERE id=1;
 IF public.mkm_gateway_live(1) OR public.mkm_gateway_live(3) THEN RAISE EXCEPTION 'logout not enforced'; END IF;
 IF NOT public.mkm_gateway_end(1,'revoked') OR public.mkm_gateway_end(1,'closed') THEN RAISE EXCEPTION 'end not idempotent'; END IF;
 x:=public.mkm_gateway_issue(1,2,1,'winbox',decode(repeat('04',32),'hex'));
 IF x IS NULL THEN RAISE EXCEPTION 'second session issue'; END IF;
 x:=public.mkm_gateway_claim(1,2,decode(repeat('04',32),'hex'));
 IF x IS NULL THEN RAISE EXCEPTION 'second session claim'; END IF;
 UPDATE public.gateway_operators SET enabled=false WHERE user_id=1;
 IF public.mkm_gateway_live(4) THEN RAISE EXCEPTION 'operator disable not enforced'; END IF;
 UPDATE public.gateway_operators SET enabled=true WHERE user_id=1;
 IF public.mkm_gateway_live(4) OR NOT EXISTS(SELECT 1 FROM public.gateway_sessions WHERE id=4 AND revoked_at IS NOT NULL AND ended_at IS NULL) THEN RAISE EXCEPTION 'disabled session revived or fence lost'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gateway_sessions WHERE id=3 AND revoked_at IS NOT NULL AND ended_at IS NULL) THEN RAISE EXCEPTION 'logout revocation not persistent'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gateway_sessions WHERE id=2 AND revoked_at IS NOT NULL AND ended_at IS NOT NULL AND ticket_hash IS NULL) THEN RAISE EXCEPTION 'logout pending ticket retained'; END IF;
 x:=public.mkm_gateway_issue(1,2,1,'winbox',decode(repeat('05',32),'hex'));
 IF x IS NULL THEN RAISE EXCEPTION 'pending issue'; END IF;
 IF public.mkm_decommission_enqueue(1,1,'archive','ARQUIVAR 1')<>'pending' THEN RAISE EXCEPTION 'decommission setup'; END IF;
 IF public.mkm_gateway_live(4) OR public.mkm_gateway_claim(1,2,decode(repeat('05',32),'hex')) IS NOT NULL
 OR public.mkm_gateway_issue(1,2,1,'winbox',decode(repeat('06',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'decommission not enforced'; END IF;
 IF (SELECT count(*) FROM public.audit_logs WHERE action='gateway.ticket_claimed')<>3 THEN RAISE EXCEPTION 'audit missing'; END IF;
END $$;
-- The decommission request invalidates only unused tickets. Claimed
-- sessions remain a barrier even after logout, expiry or a missing broker.
DO $gateway_fence$ BEGIN
 -- Move the claimed session's original timestamps together, preserving
 -- duration constraints, to prove that expiry alone cannot clear the fence.
 UPDATE public.gateway_sessions SET issued_at=issued_at-interval '9 hours',
  ticket_expires_at=ticket_expires_at-interval '9 hours',
  claimed_at=claimed_at-interval '9 hours',deadline_at=deadline_at-interval '9 hours' WHERE id=3;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing claimed fixture'; END IF;
 IF public.mkm_gateway_live(3) THEN RAISE EXCEPTION 'expired session remains live'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gateway_sessions WHERE id=5 AND ended_at IS NOT NULL AND ticket_hash IS NULL AND end_reason='revoked')
 OR NOT public.mkm_gateway_unclosed(1)
 OR EXISTS(SELECT 1 FROM public.gateway_sessions WHERE id IN(3,4) AND ended_at IS NOT NULL)
 THEN RAISE EXCEPTION 'incorrect cancellation or fence'; END IF;
 IF public.mkm_decommission_step(1,NULL)<>'isolating' THEN RAISE EXCEPTION 'isolation request failed'; END IF;
 UPDATE public.provisioning_wireguard_peers SET observed_state='absent',observed_at=clock_timestamp(),error_code=NULL WHERE reservation_id=1;
 -- This fixture supplies synthetic kernel observations, not real kernel evidence.
 IF public.mkm_decommission_step(1,clock_timestamp())<>'waiting' THEN RAISE EXCEPTION 'finalized with open session'; END IF;
 IF (SELECT enabled FROM public.provisioning_address_pool WHERE address='10.10.0.4')
 OR NOT EXISTS(SELECT 1 FROM public.equipments WHERE id=1)
 THEN RAISE EXCEPTION 'premature release or deletion'; END IF;
 BEGIN
  UPDATE public.provisioning_lifecycle SET isolated_at=clock_timestamp(),released_at=clock_timestamp() WHERE reservation_id=1;
  RAISE EXCEPTION 'direct lifecycle release bypassed fence';
 EXCEPTION WHEN check_violation THEN NULL; END;
 IF NOT public.mkm_gateway_end(3,'revoked') THEN RAISE EXCEPTION 'first close receipt missing'; END IF;
 IF public.mkm_decommission_step(1,clock_timestamp())<>'waiting' THEN RAISE EXCEPTION 'second session ignored'; END IF;
 -- DBA-only offline recovery: reject invalid evidence, duplicate IDs,
 -- any live login role and already-ended/missing rows atomically.
 BEGIN
  PERFORM public.mkm_gateway_recover_offline(ARRAY[4::bigint],'wrong');
  RAISE EXCEPTION 'invalid confirmation accepted' USING ERRCODE='P0002';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.mkm_gateway_recover_offline(ARRAY[4::bigint,4::bigint],'BROKER_STOPPED_SOCKETS_CLOSED');
  RAISE EXCEPTION 'duplicate accepted' USING ERRCODE='P0002';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 ALTER ROLE mkm_gateway_transport LOGIN;
 BEGIN
  PERFORM public.mkm_gateway_recover_offline(ARRAY[4::bigint],'BROKER_STOPPED_SOCKETS_CLOSED');
  RAISE EXCEPTION 'online role accepted' USING ERRCODE='P0002';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 ALTER ROLE mkm_gateway_transport NOLOGIN;
 BEGIN
  PERFORM public.mkm_gateway_recover_offline(ARRAY[4::bigint,3::bigint],'BROKER_STOPPED_SOCKETS_CLOSED');
  RAISE EXCEPTION 'mixed recovery accepted' USING ERRCODE='P0002';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 IF NOT public.mkm_gateway_unclosed(1) THEN RAISE EXCEPTION 'invalid recovery cleared fence'; END IF;
 IF public.mkm_gateway_recover_offline(ARRAY[4::bigint],'BROKER_STOPPED_SOCKETS_CLOSED')<>1 THEN RAISE EXCEPTION 'offline recovery failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs WHERE entity_id=4 AND action='gateway.session_recovered' AND details->>'method'='offline_dba') THEN RAISE EXCEPTION 'recovery audit missing'; END IF;
 IF NOT public.mkm_gateway_start_allowed() THEN RAISE EXCEPTION 'startup fence not cleared'; END IF;
 IF public.mkm_gateway_unclosed(1) THEN RAISE EXCEPTION 'fence not drained'; END IF;
 IF public.mkm_decommission_step(1,clock_timestamp())<>'archived' THEN RAISE EXCEPTION 'archive after close failed'; END IF;
 IF (SELECT enabled FROM public.provisioning_address_pool WHERE address='10.10.0.4') THEN RAISE EXCEPTION 'archive released address'; END IF;
 IF public.mkm_decommission_enqueue(1,1,'purge','EXCLUIR 1')<>'pending' THEN RAISE EXCEPTION 'purge enqueue failed'; END IF;
 IF public.mkm_decommission_step(1,NULL)<>'isolating' THEN RAISE EXCEPTION 'purge isolation failed'; END IF;
 IF public.mkm_decommission_step(1,clock_timestamp())<>'purged' THEN RAISE EXCEPTION 'purge after close failed'; END IF;
 IF NOT (SELECT enabled FROM public.provisioning_address_pool WHERE address='10.10.0.4')
 OR EXISTS(SELECT 1 FROM public.equipments WHERE id=1)
 OR (SELECT count(*) FROM public.gateway_sessions WHERE reservation_id=1 AND claimed_at IS NOT NULL AND ended_at IS NOT NULL)<>3
 THEN RAISE EXCEPTION 'purge or historical receipt failure'; END IF;
 IF public.mkm_gateway_claim(1,2,decode(repeat('05',32),'hex')) IS NOT NULL THEN RAISE EXCEPTION 'old ticket revived'; END IF;
END $gateway_fence$;
ROLLBACK;
\echo GATEWAY_AUTHORIZATION_POSTGRES_OK
\echo GATEWAY_LIFECYCLE_FENCE_OK
\echo GATEWAY_REVOCATION_RECOVERY_OK
