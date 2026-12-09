// Fixed SQL expressions. Never accept a client-supplied alias.
const lifecycleStatus = `CASE
    WHEN e.provisioning_reservation_id IS NULL THEN 'legacy'
    WHEN r.state = 'retired' THEN 'archived'
    WHEN w.desired_state = 'absent' THEN 'isolating'
    WHEN r.state = 'key_received' AND w.desired_state = 'present' THEN 'managed'
    ELSE 'unknown'
END`;
const lifecycleJoins = `LEFT JOIN provisioning_reservations r ON r.id = e.provisioning_reservation_id
LEFT JOIN provisioning_wireguard_peers w ON w.reservation_id = r.id`;
// Unknown managed state is not operational; legacy remains compatible.
const operational = `(${lifecycleStatus}) IN ('legacy','managed')`;
module.exports = { lifecycleStatus, lifecycleJoins, operational };
