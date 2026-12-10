BEGIN;
-- Retire only administrative secrets in the equipment inventory.
-- The monitoring credential, bootstrap credential and maintenance keys
-- belong to separate technical workflows and must not be changed here.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE public.equipments IN ACCESS EXCLUSIVE MODE;
DO $retire$
DECLARE n bigint;
BEGIN
 -- Updating a row changes updated_at, invalidating an adoption snapshot.
 -- Do not silently invalidate a prepared adoption.
 IF EXISTS (
  SELECT 1 FROM public.provisioning_adoptions a
  JOIN public.equipments e ON e.id=a.equipment_id
  WHERE a.committed_at IS NULL AND a.cancelled_at IS NULL
  AND (e.password_ciphertext IS NOT NULL OR e.password_nonce IS NOT NULL OR e.password_auth_tag IS NOT NULL)
 ) THEN RAISE EXCEPTION 'Pending adoption with legacy credentials; resolve before retirement'; END IF;

 UPDATE public.equipments
 SET password_ciphertext=NULL,password_nonce=NULL,password_auth_tag=NULL
 WHERE password_ciphertext IS NOT NULL OR password_nonce IS NOT NULL OR password_auth_tag IS NOT NULL;
 GET DIAGNOSTICS n=ROW_COUNT;
 INSERT INTO public.audit_logs(action,entity_type,details)
 VALUES('equipment.legacy_credentials_retired','equipment',
 jsonb_build_object('affected_rows',n,'database_actor',session_user));
END $retire$;
-- Keep the now-empty columns for compatibility with historical lifecycle
-- functions that explicitly set them to NULL. Reject every new secret
-- even if an old client/service attempts to populate the columns.
ALTER TABLE public.equipments ADD CONSTRAINT equipments_no_administrative_password
 CHECK(password_ciphertext IS NULL AND password_nonce IS NULL AND password_auth_tag IS NULL);
INSERT INTO public.schema_migrations(version) VALUES('034_retire_equipment_credentials.sql');
COMMIT;
