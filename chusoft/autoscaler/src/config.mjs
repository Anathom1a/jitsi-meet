/** Настройки автоскейлера из переменных окружения (список — в README.md и env.example рядом). */

function num(env, name, fallback, { min = 0 } = {}) {
    const raw = env[name];

    if (raw === undefined || raw === '') {
        return fallback;
    }
    const value = Number(raw);

    if (!Number.isFinite(value) || value < min) {
        throw new Error(`${name}: ожидается число не меньше ${min}`);
    }

    return value;
}

function list(value) {
    return (value ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

export function loadConfig(env = process.env) {
    const dryRun = env.DRY_RUN === '1' || env.DRY_RUN === 'true';
    const config = {
        dryRun,
        intervalSec: num(env, 'INTERVAL_SEC', 30, { min: 5 }),
        metricsPort: num(env, 'METRICS_PORT', 9101),

        // Мосты на основном сервере: учитываются в нагрузке, не удаляются.
        staticBridges: list(env.STATIC_BRIDGES),
        bridgeApiPort: num(env, 'BRIDGE_API_PORT', 8080, { min: 1 }),

        minBridges: num(env, 'MIN_BRIDGES', 0),
        maxBridges: num(env, 'MAX_BRIDGES', 5),
        scaleUpStress: num(env, 'SCALE_UP_STRESS', 0.6),
        scaleDownStress: num(env, 'SCALE_DOWN_STRESS', 0.25),
        scaleUpAfterSec: num(env, 'SCALE_UP_AFTER_SEC', 120),
        scaleDownAfterSec: num(env, 'SCALE_DOWN_AFTER_SEC', 900),
        cooldownSec: num(env, 'COOLDOWN_SEC', 300),
        bootGraceSec: num(env, 'BOOT_GRACE_SEC', 600),
        unhealthyAfterSec: num(env, 'UNHEALTHY_AFTER_SEC', 300),
        maxDrainSec: num(env, 'MAX_DRAIN_SEC', 6 * 3600),

        cloud: {
            folderId: env.YC_FOLDER_ID ?? '',
            zone: env.YC_ZONE || 'ru-central1-a',
            subnetId: env.YC_SUBNET_ID ?? '',
            imageId: env.YC_IMAGE_ID ?? '',
            platform: env.YC_PLATFORM || 'standard-v3',
            cores: num(env, 'JVB_CORES', 4, { min: 2 }),
            memoryGb: num(env, 'JVB_MEMORY_GB', 8, { min: 1 }),
            coreFraction: num(env, 'JVB_CORE_FRACTION', 100, { min: 5 }),
            diskGb: num(env, 'JVB_DISK_GB', 20, { min: 10 }),
            securityGroupIds: list(env.YC_SECURITY_GROUP_IDS),
            serviceAccountId: env.YC_JVB_SERVICE_ACCOUNT_ID || '',
            saKeyFile: env.YC_SA_KEY_FILE || '',
            sshKey: env.YC_SSH_KEY || ''
        },

        jvb: {
            image: env.JVB_IMAGE || 'jitsi/jvb:stable',
            xmppServer: env.JVB_XMPP_SERVER ?? '',
            xmppDomain: env.XMPP_DOMAIN || 'meet.jitsi',
            xmppAuthDomain: env.XMPP_AUTH_DOMAIN || 'auth.meet.jitsi',
            xmppInternalMucDomain: env.XMPP_INTERNAL_MUC_DOMAIN || 'internal-muc.meet.jitsi',
            jvbAuthUser: env.JVB_AUTH_USER || 'jvb',
            jvbAuthPassword: env.JVB_AUTH_PASSWORD ?? '',
            jvbBreweryMuc: env.JVB_BREWERY_MUC || 'jvbbrewery',
            publicUrl: env.PUBLIC_URL ?? ''
        }
    };

    if (config.maxBridges < config.minBridges) {
        throw new Error('MAX_BRIDGES меньше MIN_BRIDGES');
    }
    if (config.scaleDownStress >= config.scaleUpStress) {
        throw new Error('SCALE_DOWN_STRESS должен быть меньше SCALE_UP_STRESS');
    }
    if (!dryRun) {
        const required = {
            YC_FOLDER_ID: config.cloud.folderId,
            YC_SUBNET_ID: config.cloud.subnetId,
            YC_IMAGE_ID: config.cloud.imageId,
            JVB_XMPP_SERVER: config.jvb.xmppServer,
            JVB_AUTH_PASSWORD: config.jvb.jvbAuthPassword,
            PUBLIC_URL: config.jvb.publicUrl
        };
        const missing = Object.entries(required).filter(([ , v ]) => !v).map(([ k ]) => k);

        if (missing.length) {
            throw new Error(`не заданы: ${missing.join(', ')}`);
        }
    }

    return config;
}
