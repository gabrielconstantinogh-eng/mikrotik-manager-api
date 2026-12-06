BEGIN;

CREATE TABLE monitoring_event_state (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id) ON DELETE CASCADE,

    interface_id BIGINT,

    event_type VARCHAR(50) NOT NULL,

    confirmed_state VARCHAR(20) NOT NULL
        DEFAULT 'unknown',

    pending_state VARCHAR(20),

    consecutive_count INTEGER NOT NULL DEFAULT 0,

    pending_since TIMESTAMPTZ,

    last_observation_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT event_state_interface_fk
        FOREIGN KEY (equipment_id, interface_id)
        REFERENCES monitoring_interfaces(equipment_id, id)
        ON DELETE CASCADE,

    CONSTRAINT event_state_confirmed_check
        CHECK (
            confirmed_state IN (
                'unknown',
                'healthy',
                'failed'
            )
        ),

    CONSTRAINT event_state_pending_check
        CHECK (
            pending_state IN (
                'healthy',
                'failed'
            )
        ),

    CONSTRAINT event_state_count_check
        CHECK (consecutive_count >= 0),

    CONSTRAINT event_state_pending_consistency
        CHECK (
            (
                pending_state IS NULL
                AND pending_since IS NULL
                AND consecutive_count = 0
            )
            OR
            (
                pending_state IS NOT NULL
                AND pending_since IS NOT NULL
                AND consecutive_count > 0
                AND pending_state <> confirmed_state
            )
        )
);

-- Um estado por tipo de evento do equipamento.

CREATE UNIQUE INDEX uq_event_state_equipment
    ON monitoring_event_state (
        equipment_id,
        event_type
    )
    WHERE interface_id IS NULL;

-- Um estado por tipo de evento da interface.

CREATE UNIQUE INDEX uq_event_state_interface
    ON monitoring_event_state (
        equipment_id,
        interface_id,
        event_type
    )
    WHERE interface_id IS NOT NULL;

-- Impede incidentes simultâneos duplicados
-- do mesmo tipo para o equipamento.

CREATE UNIQUE INDEX uq_open_equipment_event
    ON monitoring_events (
        equipment_id,
        event_type
    )
    WHERE interface_id IS NULL
      AND resolved_at IS NULL;

-- Impede incidentes simultâneos duplicados
-- do mesmo tipo para a interface.

CREATE UNIQUE INDEX uq_open_interface_event
    ON monitoring_events (
        equipment_id,
        interface_id,
        event_type
    )
    WHERE interface_id IS NOT NULL
      AND resolved_at IS NULL;

CREATE TRIGGER trg_monitoring_event_state_updated_at
    BEFORE UPDATE ON monitoring_event_state
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at();

INSERT INTO schema_migrations (version)
VALUES ('004_monitoring_event_state.sql');

COMMIT;