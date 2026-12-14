'use strict';

// Deployment contract only. Runtime consumers must explicitly adopt this
// contract before primary provisioning can be enabled. No environment
// variables may independently override individual security boundaries.
const profiles = Object.freeze({
    lab: Object.freeze({
        name: 'lab', database: 'mkm_routeros_lab', dbPort: 55432,
        namespace: 'mkm-vpn', hub: 'mkm-hub', source: '10.10.0.1',
        prefix: '10.10.0.', udpPort: 51821,
        namespaceHandle: '/run/mkm-gateway-netns',
        brokerSocket: '/run/mkm-gateway-broker.sock',
        guardSocket: '/run/mkm-gateway-guard.sock',
        transportRole: 'mkm_gateway_transport', agentRole: 'mkm_wireguard_agent',
        certificateRole: 'mkm_certificate_manager', renewalRole: 'mkm_certificate_renewal',
        renewalNamespaceHandle: '/run/mkm-renewal-netns',
        maintenanceNamespaceHandle: '/run/mkm-maintenance-netns', maintenanceRole: 'mkm_maintenance', enrollmentRole: 'mkm_enrollment_worker',
        enrollmentSocket: '/run/mkm-enrollment-probe.sock',
        monitorSocket: '/run/mkm-monitor-transport/rest.sock', monitorRole: 'mkm_monitor_transport',
        verifierRole: 'mkm_certificate_verifier', verifyLoginRole: 'mkm_renewal_verify', verifyState: '/var/lib/mkm-renewal-verify-batch'
    }),
    primary: Object.freeze({
        name: 'primary', database: 'mikrotik_manager', dbPort: 5432,
        namespace: 'mkm-primary-vpn', hub: 'mkm-primary', source: '10.11.0.1',
        prefix: '10.11.0.', udpPort: 51822,
        namespaceHandle: '/run/mkm-primary-gateway-netns',
        brokerSocket: '/run/mkm-primary-gateway-broker.sock',
        guardSocket: '/run/mkm-primary-gateway-guard.sock',
        transportRole: 'mkm_primary_transport', agentRole: 'mkm_primary_wg_agent',
        certificateRole: 'mkm_primary_cert_manager', renewalRole: 'mkm_primary_cert_renewal',
        renewalNamespaceHandle: '/run/mkm-primary-renewal-netns',
        caCertPath: '/etc/mikrotik-manager/primary/pki/ca.crt',
        caKeyPath: '/etc/mikrotik-manager/primary/pki/ca.key',
        maintenanceNamespaceHandle: '/run/mkm-primary-maintenance-netns', maintenanceRole: 'mkm_primary_maintenance', enrollmentRole: 'mkm_primary_enrollment',
        enrollmentSocket: '/run/mkm-primary-enrollment-probe.sock',
        monitorSocket: '/run/mkm-primary-monitor-transport/rest.sock', monitorRole: 'mkm_primary_monitor_transport',
        verifierRole: 'mkm_primary_cert_verifier', verifyLoginRole: 'mkm_primary_renewal_verify', verifyState: '/var/lib/mikrotik-manager/primary/verify',
        maintenanceKeys: '/etc/mikrotik-manager/primary/maintenance/keys',
        maintenanceState: '/var/lib/mikrotik-manager/primary/renewal'
    })
});

function deploymentProfile(name) {
    if (typeof name !== 'string' || !Object.hasOwn(profiles,name))
        throw Error('MKM_DEPLOYMENT_PROFILE_REQUIRED');
    return profiles[name];
}

function profileAddress(name, host) {
    const p = deploymentProfile(name);
    if (typeof host !== 'string' || !host.startsWith(p.prefix))
        throw Error('MKM_DEPLOYMENT_ADDRESS');
    const octet = host.slice(p.prefix.length);
    if (!/^[1-9][0-9]{0,2}$/.test(octet) || Number(octet)<4 || Number(octet)>254)
        throw Error('MKM_DEPLOYMENT_ADDRESS');
    return host;
}

module.exports = { deploymentProfile, profileAddress };
