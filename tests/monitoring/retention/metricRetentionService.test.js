
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    DEFAULT_POLICY,
    validatePolicy,
    alignTimestamp,
    calculateCutoffs,
    calculateAverage,
    calculatePacketLoss,
    buildRollupQuery,
    runMetricRetention
} = require(
    '../../../src/modules/monitoring/retention/metricRetentionService'
);

test('Política padrão de retenção é válida', () => {
    assert.doesNotThrow(() => {
        validatePolicy(DEFAULT_POLICY);
    });
});

test('Rejeita períodos de retenção negativos', () => {
    assert.throws(() => {
        validatePolicy({
            ...DEFAULT_POLICY,
            rawRetentionDays: -1
        });
    });
});

test('Rejeita períodos de retenção inconsistentes', () => {
    assert.throws(() => {
        validatePolicy({
            ...DEFAULT_POLICY,
            rawRetentionDays: 100
        });
    });
});

test('Rejeita tamanho de lote inválido', () => {
    for (const batchSize of [
        0,
        -1,
        1.5,
        50001,
        NaN,
        Infinity
    ]) {
        assert.throws(() => {
            validatePolicy({
                ...DEFAULT_POLICY,
                batchSize
            });
        });
    }
});

test('Rejeita quantidade excessiva de lotes', () => {
    assert.throws(() => {
        validatePolicy({
            ...DEFAULT_POLICY,
            maxBatchesPerStage: 101
        });
    });
});

test('Alinha timestamp em cinco minutos', () => {
    assert.equal(
        alignTimestamp(
            '2026-12-06T02:19:25.976Z',
            300
        ),
        '2026-12-06T02:15:00.000Z'
    );
});

test('Alinha timestamp em uma hora', () => {
    assert.equal(
        alignTimestamp(
            '2026-12-06T02:19:25.976Z',
            3600
        ),
        '2026-12-06T02:00:00.000Z'
    );
});

test('Preserva timestamp já alinhado', () => {
    assert.equal(
        alignTimestamp(
            '2026-12-06T02:15:00.000Z',
            300
        ),
        '2026-12-06T02:15:00.000Z'
    );
});

test('Alinhamento considera o fuso horário', () => {
    assert.equal(
        alignTimestamp(
            '2026-12-05T23:19:25-03:00',
            300
        ),
        '2026-12-06T02:15:00.000Z'
    );
});

test('Rejeita timestamps inválidos', () => {
    for (const value of [
        null,
        undefined,
        'invalid'
    ]) {
        assert.throws(() => {
            alignTimestamp(value, 300);
        });
    }
});

test('Rejeita resolução não suportada', () => {
    assert.throws(() => {
        alignTimestamp(
            '2026-12-06T02:19:25Z',
            60
        );
    });
});

test('Calcula limites da política padrão', () => {
    const result = calculateCutoffs(
        '2026-12-06T02:19:25Z'
    );

    assert.deepEqual(result, {
        raw: '2026-11-29T02:15:00.000Z',
        fiveMinute: '2026-09-07T02:00:00.000Z',
        hourly: '2025-12-06T02:00:00.000Z'
    });
});

test('Aceita política personalizada', () => {
    const result = calculateCutoffs(
        '2026-12-06T02:19:25Z',
        {
            rawRetentionDays: 1,
            fiveMinuteRetentionDays: 2,
            hourlyRetentionDays: 3
        }
    );

    assert.deepEqual(result, {
        raw: '2026-12-05T02:15:00.000Z',
        fiveMinute: '2026-12-04T02:00:00.000Z',
        hourly: '2026-12-03T02:00:00.000Z'
    });
});

test('Calcula média ponderada por amostras', () => {
    assert.equal(
        calculateAverage(200 + 400, 10 + 5),
        40
    );
});

test('Preserva média igual a zero', () => {
    assert.equal(
        calculateAverage(0, 10),
        0
    );
});

test('Ausência de amostras não produz média zero', () => {
    assert.equal(
        calculateAverage(0, 0),
        null
    );
});

test('Rejeita valores inválidos de média', () => {
    assert.equal(
        calculateAverage(Infinity, 10),
        null
    );

    assert.equal(
        calculateAverage(null, 10),
        null
    );

    assert.equal(
        calculateAverage(100, -1),
        null
    );
});

test('Calcula perda consolidada de pacotes', () => {
    assert.equal(
        calculatePacketLoss(60, 54),
        10
    );
});

test('Calcula perda ponderada pelos pacotes enviados', () => {
    assert.equal(
        calculatePacketLoss(6 + 12, 3 + 12),
        16.666667
    );
});

test('Preserva perda total de pacotes', () => {
    assert.equal(
        calculatePacketLoss(6, 0),
        100
    );
});

test('Preserva ausência de perda de pacotes', () => {
    assert.equal(
        calculatePacketLoss(6, 6),
        0
    );
});

test('Ausência de sondagem não produz perda zero', () => {
    assert.equal(
        calculatePacketLoss(0, 0),
        null
    );
});

test('Rejeita contadores de pacotes inconsistentes', () => {
    for (const [sent, received] of [
        [6, 7],
        [6, -1],
        [null, 0],
        [6, null],
        [6, 1.5],
        ['6', 6]
    ]) {
        assert.equal(
            calculatePacketLoss(sent, received),
            null
        );
    }
});

test('Agregação bruta utiliza registros removidos', () => {
    const sql = buildRollupQuery('raw');

    assert.match(
        sql,
        /DELETE FROM monitoring_metrics/
    );

    assert.match(sql, /FROM removed/);

    assert.match(
        sql,
        /COUNT\(\*\)::BIGINT AS sample_count/
    );
});

test('Agregação horária preserva contagem original', () => {
    const sql = buildRollupQuery('fiveMinute');

    assert.match(
        sql,
        /SUM\(sample_count\)::BIGINT/
    );

    assert.match(sql, /SUM\(value_sum\)/);
    assert.match(sql, /MIN\(value_min\)/);
    assert.match(sql, /MAX\(value_max\)/);
});

test('Agregação suporta equipamentos e interfaces', () => {
    const sql = buildRollupQuery('raw');

    assert.match(
        sql,
        /WHERE interface_id IS NULL/
    );

    assert.match(
        sql,
        /WHERE interface_id IS NOT NULL/
    );
});

test('Agregação não utiliza tabela de incidentes', () => {
    for (const source of [
        'raw',
        'fiveMinute'
    ]) {
        assert.doesNotMatch(
            buildRollupQuery(source),
            /monitoring_events|monitoring_event_state/
        );
    }
});

test('Rejeita origem de agregação inválida', () => {
    assert.throws(() => {
        buildRollupQuery('invalid');
    });
});

test('Ignora execução quando outra instância possui lock', async () => {
    const calls = [];
    let released = false;

    const database = {
        async connect() {
            return {
                async query(sql) {
                    calls.push(sql.trim());

                    return {
                        rows: [
                            { acquired: false }
                        ]
                    };
                },

                release() {
                    released = true;
                }
            };
        }
    };

    const result = await runMetricRetention(
        {},
        database
    );

    assert.equal(result.skipped, true);

    assert.equal(
        result.reason,
        'already_running'
    );

    assert.equal(calls.length, 1);
    assert.equal(released, true);
});

test('Rejeita política inválida antes de acessar banco', async () => {
    const database = {
        async connect() {
            assert.fail(
                'Não deveria acessar o banco.'
            );
        }
    };

    await assert.rejects(
        runMetricRetention({
            policy: {
                batchSize: 0
            }
        }, database)
    );
});

function createMockDatabase({
    sourceRows = 0,
    failAggregation = false
} = {}) {
    const calls = [];

    const state = {
        released: false,
        discarded: false
    };

    const database = {
        async connect() {
            return {
                async query(sql) {
                    const command = sql.trim();

                    calls.push(command);

                    if (
                        command.includes(
                            'pg_try_advisory_lock'
                        )
                    ) {
                        return {
                            rows: [
                                { acquired: true }
                            ]
                        };
                    }

                    if (
                        command.includes(
                            'pg_advisory_unlock'
                        )
                    ) {
                        return {
                            rows: [
                                { released: true }
                            ]
                        };
                    }

                    if (
                        command.includes(
                            'equipment_rollups AS'
                        )
                    ) {
                        if (failAggregation) {
                            throw new Error(
                                'Falha simulada.'
                            );
                        }

                        return {
                            rows: [{
                                source_rows: sourceRows,
                                rollups_written:
                                    sourceRows > 0
                                        ? 1
                                        : 0
                            }]
                        };
                    }

                    if (
                        command.startsWith(
                            'WITH selected'
                        )
                    ) {
                        return {
                            rowCount: 0
                        };
                    }

                    return {
                        rows: []
                    };
                },

                release(discard) {
                    state.released = true;
                    state.discarded = discard;
                }
            };
        }
    };

    return {
        database,
        calls,
        state
    };
}

test('Executa os três estágios de retenção', async () => {
    const {
        database,
        calls,
        state
    } = createMockDatabase();

    const result = await runMetricRetention(
        {},
        database
    );

    assert.equal(result.skipped, false);

    assert.equal(result.raw.batches, 1);
    assert.equal(result.fiveMinute.batches, 1);
    assert.equal(result.hourly.batches, 1);

    assert.equal(result.raw.sourceRows, 0);
    assert.equal(result.hourly.deletedRows, 0);

    assert.equal(
        calls.filter(
            command => command === 'COMMIT'
        ).length,
        3
    );

    assert.equal(state.released, true);
    assert.equal(state.discarded, false);
});


test('Respeita limite de lotes por estágio', async () => {
    const { database } = createMockDatabase({
        sourceRows: 10
    });

    const result = await runMetricRetention({
        policy: {
            batchSize: 10,
            maxBatchesPerStage: 2
        }
    }, database);

    assert.equal(result.raw.batches, 2);
    assert.equal(result.raw.sourceRows, 20);
    assert.equal(result.raw.limitReached, true);

    assert.equal(result.fiveMinute.skipped, true);
    assert.equal(
        result.fiveMinute.reason,
        'raw_backlog'
    );

    assert.equal(result.fiveMinute.batches, 0);

    assert.equal(result.hourly.skipped, true);
    assert.equal(
        result.hourly.reason,
        'raw_backlog'
    );

    assert.equal(result.hourly.batches, 0);
});


test('Falha na agregação executa rollback e libera lock', async () => {
    const {
        database,
        calls,
        state
    } = createMockDatabase({
        failAggregation: true
    });

    await assert.rejects(
        runMetricRetention({}, database),
        /Falha simulada/
    );

    assert.ok(calls.includes('ROLLBACK'));

    assert.ok(
        calls.some(command =>
            command.includes('pg_advisory_unlock')
        )
    );

    assert.equal(
        calls.includes('COMMIT'),
        false
    );

    assert.equal(state.released, true);
    assert.equal(state.discarded, true);


    test('Agregação bruta inclui identidade do peer', () => {
        const sql = buildRollupQuery('raw');
    
        assert.match(sql, /peer_rollups AS/i);
    
        assert.match(
            sql,
            /GROUP BY\s+equipment_id,\s+interface_id,\s+peer_id/i
        );
    });
    
    test('Agregação horária preserva identidade do peer', () => {
        const sql = buildRollupQuery('fiveMinute');
    
        assert.match(sql, /peer_rollups AS/i);
    
        assert.match(
            sql,
            /GROUP BY\s+equipment_id,\s+interface_id,\s+peer_id/i
        );
    
        assert.match(
            sql,
            /SUM\(sample_count\)/i
        );
    });
    
    test('Agregação separa interfaces e peers', () => {
        for (const source of ['raw', 'fiveMinute']) {
            const sql = buildRollupQuery(source);
    
            assert.match(
                sql,
                /WHERE interface_id IS NOT NULL AND peer_id IS NULL/i
            );
    
            assert.match(
                sql,
                /WHERE peer_id IS NOT NULL/i
            );
    
            assert.match(
                sql,
                /ON CONFLICT\s*\(\s*equipment_id,\s*interface_id,\s*peer_id,/i
            );
        }
    });
    
    test('Rejeita origem de agregação desconhecida', () => {
        assert.throws(() => {
            buildRollupQuery('invalid');
        });
    });
    

});