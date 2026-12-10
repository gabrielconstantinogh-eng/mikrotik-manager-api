BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_key_gc_target(bigint),public.mkm_key_gc_next(),public.mkm_key_gc_record(bigint,text) TO mkm_enrollment_worker;
COMMIT;
