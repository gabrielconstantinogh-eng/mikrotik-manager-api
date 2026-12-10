\set ON_ERROR_STOP on
BEGIN;
DO $verify$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.equipments WHERE id=900000 AND name='credential-fixture'
 AND username='fixture-admin' AND password_ciphertext IS NULL AND password_nonce IS NULL AND password_auth_tag IS NULL)
 THEN RAISE EXCEPTION 'Inventory purge failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.monitoring_settings WHERE equipment_id=900000 AND enabled
 AND username='mkmanager-monitor' AND password_ciphertext=decode('5678','hex')
 AND password_nonce=decode(repeat('03',12),'hex') AND password_auth_tag=decode(repeat('04',16),'hex'))
 THEN RAISE EXCEPTION 'Monitoring credential changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.audit_logs WHERE action='equipment.legacy_credentials_retired'
 AND details->>'affected_rows'='1') THEN RAISE EXCEPTION 'Missing audit receipt'; END IF;
 BEGIN
  UPDATE public.equipments SET password_ciphertext=decode('1234','hex'),
   password_nonce=decode(repeat('01',12),'hex'),password_auth_tag=decode(repeat('02',16),'hex')
   WHERE id=900000;
  RAISE EXCEPTION 'Credential write accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO public.equipments(name,host,username,password_ciphertext,password_nonce,password_auth_tag)
   VALUES('forbidden','192.0.2.50','fixture-admin',decode('12','hex'),
   decode(repeat('01',12),'hex'),decode(repeat('02',16),'hex'));
  RAISE EXCEPTION 'Credential insert accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $verify$;
ROLLBACK;
-- Keep authorization fixture identities and sequences independent.
DELETE FROM public.equipments WHERE id=900000;
ALTER TABLE public.equipments ALTER COLUMN id RESTART WITH 1;
\echo GATEWAY_LEGACY_CREDENTIALS_RETIRED_OK
