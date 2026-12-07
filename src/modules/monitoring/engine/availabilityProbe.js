const { RouterOSRestClient, RouterOSRestError } = require('../../../integrations/routeros/routerosRestClient');
const { getMonitoringCredentials } = require('../configuration/monitoringRepository');

// Sem INSERT de métricas. O chamador usa a transação de estado e
// incidentes existente, com o mesmo lock por equipamento.
async function probeAvailability(equipmentId, {
    getCredentials = getMonitoringCredentials,
    createClient = credentials => new RouterOSRestClient(credentials)
} = {}) {
    const credentials = await getCredentials(equipmentId);
    if (!credentials) return null;
    const routeros = createClient(credentials);
    try {
        const identity = await routeros.getIdentity();
        const item = Array.isArray(identity) && identity.length === 1 ? identity[0] : identity;
        if (!item || Array.isArray(item) || typeof item.name !== 'string' || !item.name.trim()) {
            throw new RouterOSRestError('Resposta de identidade inválida.', 'INVALID_IDENTITY_RESPONSE');
        }
        return { error: null };
    } catch (error) {
        if (!(error instanceof RouterOSRestError)) throw error;
        return { error };
    }
}

module.exports = { probeAvailability };
