BEGIN;

-- Only the named principal database switches its management subnet.
-- Lab and disposable regression databases retain the original constraint.
-- No pool entries are seeded and no existing addresses are rewritten.
DO $migration$
DECLARE old_name text; matches integer;
BEGIN
    IF current_database() = 'mikrotik_manager' THEN
        LOCK TABLE public.provisioning_address_pool IN ACCESS EXCLUSIVE MODE;
        IF EXISTS (SELECT 1 FROM public.provisioning_address_pool)
            OR EXISTS (SELECT 1 FROM public.provisioning_reservations)
            OR EXISTS (SELECT 1 FROM public.equipments WHERE provisioning_reservation_id IS NOT NULL)
        THEN RAISE EXCEPTION 'Primary provisioning must be empty before subnet conversion'; END IF;

        SELECT count(*), min(conname::text) INTO matches, old_name
        FROM pg_catalog.pg_constraint
        WHERE conrelid='public.provisioning_address_pool'::regclass
          AND contype='c'
          AND pg_get_constraintdef(oid) LIKE '%10.10.0.4%'
          AND pg_get_constraintdef(oid) LIKE '%10.10.0.254%';
        IF matches <> 1 THEN RAISE EXCEPTION 'Unexpected original pool constraint'; END IF;

        ALTER TABLE public.provisioning_address_pool
            ADD CONSTRAINT provisioning_address_pool_primary_range CHECK (
                family(address)=4 AND masklen(address)=32
                AND address >= '10.11.0.4'::inet
                AND address <= '10.11.0.254'::inet
            );
        EXECUTE format('ALTER TABLE public.provisioning_address_pool DROP CONSTRAINT %I', old_name);
    END IF;
END $migration$;

INSERT INTO public.schema_migrations(version) VALUES ('035_primary_provisioning_range.sql');
COMMIT;
