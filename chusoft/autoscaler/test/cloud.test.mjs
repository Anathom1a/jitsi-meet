import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants, createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { parseStats } from '../src/jvb.mjs';
import { Scaler } from '../src/scaler.mjs';
import { jvbUserData, shellQuote } from '../src/userData.mjs';
import { createInstanceBody, MANAGED_LABEL, serviceAccountJwt, toBridge, YandexCloud } from '../src/yandex.mjs';

const ENV = {
    YC_FOLDER_ID: 'b1gfolder',
    YC_SUBNET_ID: 'e9bsubnet',
    YC_IMAGE_ID: 'fd8image',
    JVB_XMPP_SERVER: '10.128.0.5',
    JVB_AUTH_PASSWORD: "pa'ss$word",
    PUBLIC_URL: 'https://meet.chusoft.ru',
    STATIC_BRIDGES: 'http://jvb:8080'
};

test('config: defaults, validation and required cloud settings', () => {
    const c = loadConfig(ENV);

    assert.equal(c.maxBridges, 5);
    assert.deepEqual(c.staticBridges, [ 'http://jvb:8080' ]);
    assert.equal(c.cloud.zone, 'ru-central1-a');
    assert.throws(() => loadConfig({ ...ENV, YC_FOLDER_ID: '' }), /YC_FOLDER_ID/);
    assert.throws(() => loadConfig({ ...ENV, MIN_BRIDGES: '4', MAX_BRIDGES: '2' }), /MAX_BRIDGES/);
    assert.throws(() => loadConfig({ ...ENV, SCALE_DOWN_STRESS: '0.7' }), /SCALE_DOWN_STRESS/);
    assert.throws(() => loadConfig({ ...ENV, MAX_BRIDGES: 'много' }), /MAX_BRIDGES/);
    assert.equal(loadConfig({ DRY_RUN: '1' }).dryRun, true);
});

test('parses JVB stats', () => {
    assert.deepEqual(parseStats({ stress_level: 0.42, participants: 7, conferences: 2, drain: false }),
        { stress: 0.42, participants: 7, conferences: 2, drain: false });
    assert.deepEqual(parseStats({ stress_level: 'x', drain: 'true' }),
        { stress: 0, participants: 0, conferences: 0, drain: true });
});

test('user-data quotes secrets and is valid bash', () => {
    const c = loadConfig(ENV);
    const script = jvbUserData({ ...c.jvb, jvbImage: c.jvb.image });

    assert.match(script, /^#!\/bin\/bash/);
    assert.ok(script.includes(`-e JVB_AUTH_PASSWORD=${shellQuote("pa'ss$word")}`));
    assert.ok(script.includes('-e XMPP_SERVER=\'10.128.0.5\''));
    assert.ok(script.includes('JVB_ADVERTISE_IPS="$PUBLIC_IP"'));
    const dir = mkdtempSync(join(tmpdir(), 'jvb-'));
    const file = join(dir, 'user-data.sh');

    writeFileSync(file, script);
    try {
        execFileSync('bash', [ '-n', file ]);
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
    }
    assert.equal(execFileSync('bash', [ '-c', `printf %s ${shellQuote("a'b $c")}` ]).toString(), "a'b $c");
});

test('instance body and parsing', () => {
    const c = loadConfig({ ...ENV, YC_SECURITY_GROUP_IDS: 'sg1,sg2', JVB_MEMORY_GB: '8' });
    const body = createInstanceBody(c.cloud, '#!/bin/bash', 1_800_000_000_000);

    assert.equal(body.folderId, 'b1gfolder');
    assert.deepEqual(body.labels, MANAGED_LABEL);
    assert.equal(body.resourcesSpec.memory, String(8 * 1024 ** 3));
    assert.equal(body.metadata['user-data'], '#!/bin/bash');
    assert.equal(body.bootDiskSpec.diskSpec.imageId, 'fd8image');
    assert.deepEqual(body.networkInterfaceSpecs[0].securityGroupIds, [ 'sg1', 'sg2' ]);
    assert.match(body.name, /^jvb-[0-9a-z]+-[0-9a-f]{4}$/);

    assert.deepEqual(toBridge({
        id: 'i1',
        name: 'jvb-1',
        status: 'RUNNING',
        createdAt: '2026-11-26T10:00:00Z',
        networkInterfaces: [ { primaryV4Address: { address: '10.0.0.7', oneToOneNat: { address: '51.250.1.2' } } } ]
    }), {
        id: 'i1',
        name: 'jvb-1',
        status: 'RUNNING',
        createdAt: Date.parse('2026-11-26T10:00:00Z'),
        internalIp: '10.0.0.7',
        publicIp: '51.250.1.2'
    });
});

test('service account JWT is PS256-signed', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = { id: 'aje-key', service_account_id: 'aje-sa', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    const [ header, payload, signature ] = serviceAccountJwt(key, 1_800_000_000_000).split('.');

    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { typ: 'JWT', alg: 'PS256', kid: 'aje-key' });
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));

    assert.equal(claims.iss, 'aje-sa');
    assert.equal(claims.aud, 'https://iam.api.cloud.yandex.net/iam/v1/tokens');
    assert.equal(claims.exp - claims.iat, 3600);
    const verifier = createVerify('RSA-SHA256');

    verifier.update(`${header}.${payload}`);
    assert.ok(verifier.verify({
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST
    }, Buffer.from(signature, 'base64url')));
});

test('YandexCloud lists only its own instances, across pages', async () => {
    const calls = [];
    const fake = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        if (String(url).startsWith('http://169.254.169.254')) {
            return Response.json({ access_token: 't0ken', expires_in: 3600 });
        }
        const page = new URL(url).searchParams.get('pageToken');

        return Response.json(page
            ? { instances: [ { id: 'i3', name: 'jvb-3', status: 'RUNNING', createdAt: '2026-11-26T10:00:00Z', labels: MANAGED_LABEL } ] }
            : {
                instances: [
                    { id: 'i1', name: 'jvb-1', status: 'RUNNING', createdAt: '2026-11-26T10:00:00Z', labels: MANAGED_LABEL },
                    { id: 'i2', name: 'db', status: 'RUNNING', createdAt: '2026-11-26T10:00:00Z', labels: {} }
                ],
                nextPageToken: 'p2'
            });
    };
    const cloud = new YandexCloud(loadConfig(ENV).cloud, fake);

    assert.deepEqual((await cloud.list()).map(b => b.id), [ 'i1', 'i3' ]);
    assert.equal(calls.filter(c => c.url.includes('169.254')).length, 1, 'token is cached');
    assert.equal(calls[1].init.headers.Authorization, 'Bearer t0ken');
});

test('Scaler applies actions: drain via the bridge API, create with user-data, dry run does nothing', async () => {
    const T = 1_800_000_000_000;
    const config = { ...loadConfig(ENV), scaleDownAfterSec: 0, cooldownSec: 0 };
    const created = [];
    const requests = [];
    const cloud = {
        list: async () => [ { id: 'i1', name: 'jvb-1', status: 'RUNNING', createdAt: T - 3600_000, internalIp: '10.0.0.7' } ],
        create: async userData => {
            created.push(userData);

            return { id: 'op1' };
        },
        remove: async () => assert.fail('nothing to delete')
    };
    const fetchImpl = async (url, init = {}) => {
        requests.push(`${init.method ?? 'GET'} ${url}`);

        return Response.json({ stress_level: 0.05, participants: 1, conferences: 1, drain: false });
    };
    const logs = [];
    const scaler = new Scaler({ config, cloud, fetchImpl, log: l => logs.push(JSON.parse(l)), now: () => T });

    await scaler.step();
    await scaler.step();
    assert.ok(requests.includes('POST http://10.0.0.7:8080/colibri/drain/enable'));
    assert.deepEqual(logs.at(-1), { action: 'drain', reason: 'low_load', id: 'i1', name: 'jvb-1' });
    assert.match(scaler.metrics(), /chusoft_autoscaler_bridges\{state="active"\} 1/);

    const dry = new Scaler({ config: { ...config, dryRun: true, minBridges: 2, maxBridges: 3 }, cloud, fetchImpl,
        log: l => logs.push(JSON.parse(l)), now: () => T });

    await dry.step();
    assert.equal(created.length, 0);
    assert.equal(logs.at(-1).dryRun, true);

    const real = new Scaler({ config: { ...config, minBridges: 2, maxBridges: 3 }, cloud, fetchImpl, log: () => {}, now: () => T });

    await real.step();
    assert.equal(created.length, 1);
    assert.match(created[0], /docker run -d --name jvb/);
});
