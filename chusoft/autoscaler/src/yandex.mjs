import { createSign, constants, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/**
 * Машины видеомостов в Yandex Cloud Compute (REST API v1).
 * Свои машины автоскейлер узнаёт по метке managed-by=chusoft-autoscaler.
 *
 * IAM-токен: на машине Yandex Cloud с сервисным аккаунтом — из сервиса метаданных,
 * иначе — по авторизованному ключу сервисного аккаунта (YC_SA_KEY_FILE, JSON из `yc iam key create`).
 */

const COMPUTE = 'https://compute.api.cloud.yandex.net/compute/v1';
const IAM_TOKENS = 'https://iam.api.cloud.yandex.net/iam/v1/tokens';
const METADATA_TOKEN = 'http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token';

export const MANAGED_LABEL = { 'managed-by': 'chusoft-autoscaler', role: 'jvb' };

const b64url = data => Buffer.from(data).toString('base64url');

/** JWT PS256 для обмена ключа сервисного аккаунта на IAM-токен. */
export function serviceAccountJwt(key, now = Date.now()) {
    const iat = Math.floor(now / 1000);
    const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'PS256', kid: key.id }));
    const payload = b64url(JSON.stringify({ iss: key.service_account_id, aud: IAM_TOKENS, iat, exp: iat + 3600 }));
    const signer = createSign('RSA-SHA256');

    signer.update(`${header}.${payload}`);
    const signature = signer.sign({
        key: key.private_key,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST
    });

    return `${header}.${payload}.${b64url(signature)}`;
}

/** Приводит машину из ответа API к виду, который понимает policy.mjs. */
export function toBridge(instance) {
    const nic = instance.networkInterfaces?.[0];

    return {
        id: instance.id,
        name: instance.name,
        status: instance.status,
        createdAt: Date.parse(instance.createdAt),
        internalIp: nic?.primaryV4Address?.address ?? null,
        publicIp: nic?.primaryV4Address?.oneToOneNat?.address ?? null
    };
}

export function createInstanceBody(c, userData, now = Date.now()) {
    return {
        folderId: c.folderId,
        name: `jvb-${now.toString(36)}-${randomBytes(2).toString('hex')}`,
        description: 'Видеомост Чусофт встречи (автоскейлер)',
        labels: MANAGED_LABEL,
        zoneId: c.zone,
        platformId: c.platform,
        resourcesSpec: {
            cores: String(c.cores),
            memory: String(c.memoryGb * 1024 ** 3),
            coreFraction: String(c.coreFraction)
        },
        metadata: { 'user-data': userData, ...(c.sshKey ? { 'ssh-keys': c.sshKey } : {}) },
        bootDiskSpec: {
            autoDelete: true,
            diskSpec: { size: String(c.diskGb * 1024 ** 3), imageId: c.imageId, typeId: 'network-ssd' }
        },
        networkInterfaceSpecs: [
            {
                subnetId: c.subnetId,
                primaryV4AddressSpec: { oneToOneNatSpec: { ipVersion: 'IPV4' } },
                ...(c.securityGroupIds.length ? { securityGroupIds: c.securityGroupIds } : {})
            }
        ],
        ...(c.serviceAccountId ? { serviceAccountId: c.serviceAccountId } : {})
    };
}

export class YandexCloud {
    constructor(config, fetchImpl = fetch) {
        this.c = config;
        this.fetch = fetchImpl;
        this.token = null;
        this.tokenExpires = 0;
    }

    async iamToken() {
        if (this.token && Date.now() < this.tokenExpires - 5 * 60 * 1000) {
            return this.token;
        }
        if (this.c.saKeyFile) {
            const key = JSON.parse(await readFile(this.c.saKeyFile, 'utf8'));
            const res = await this.fetch(IAM_TOKENS, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ jwt: serviceAccountJwt(key) }),
                signal: AbortSignal.timeout(10000)
            });

            if (!res.ok) {
                throw new Error(`IAM token: HTTP ${res.status}`);
            }
            const body = await res.json();

            this.token = body.iamToken;
            this.tokenExpires = Date.parse(body.expiresAt);
        } else {
            const res = await this.fetch(METADATA_TOKEN, {
                headers: { 'Metadata-Flavor': 'Google' },
                signal: AbortSignal.timeout(5000)
            });

            if (!res.ok) {
                throw new Error(`metadata token: HTTP ${res.status}`);
            }
            const body = await res.json();

            this.token = body.access_token;
            this.tokenExpires = Date.now() + body.expires_in * 1000;
        }

        return this.token;
    }

    async request(method, path, body) {
        const res = await this.fetch(`${COMPUTE}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${await this.iamToken()}`,
                ...(body ? { 'Content-Type': 'application/json' } : {})
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(30000)
        });

        if (!res.ok) {
            throw new Error(`${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
        }

        return res.json();
    }

    /** Машины автоскейлера в каталоге. */
    async list() {
        const result = [];
        let pageToken = '';

        do {
            const query = new URLSearchParams({ folderId: this.c.folderId, pageSize: '1000' });

            if (pageToken) {
                query.set('pageToken', pageToken);
            }
            const page = await this.request('GET', `/instances?${query}`);

            for (const instance of page.instances ?? []) {
                if (instance.labels?.['managed-by'] === MANAGED_LABEL['managed-by']) {
                    result.push(toBridge(instance));
                }
            }
            pageToken = page.nextPageToken ?? '';
        } while (pageToken);

        return result;
    }

    async create(userData) {
        return this.request('POST', '/instances', createInstanceBody(this.c, userData));
    }

    async remove(id) {
        return this.request('DELETE', `/instances/${encodeURIComponent(id)}`);
    }
}
