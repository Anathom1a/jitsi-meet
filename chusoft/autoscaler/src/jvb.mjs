/**
 * Частный HTTP API видеомоста (порт 8080, открыт только во внутренней сети):
 *  - GET  /colibri/stats         — нагрузка (stress_level), участники, конференции, флаг drain;
 *  - POST /colibri/drain/enable  — не принимать новые конференции, текущие доживают;
 *  - POST /colibri/drain/disable — вернуть мост в работу.
 */

const TIMEOUT_MS = 5000;

/** @returns {import('./policy.mjs').BridgeStats} */
export function parseStats(json) {
    const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

    return {
        stress: num(json.stress_level),
        participants: num(json.participants),
        conferences: num(json.conferences),
        drain: json.drain === true || json.drain === 'true'
    };
}

/**
 * @param {string} baseUrl — например http://10.128.0.12:8080
 * @returns {Promise<import('./policy.mjs').BridgeStats | null>} null — мост не отвечает
 */
export async function fetchStats(baseUrl, fetchImpl = fetch) {
    try {
        const res = await fetchImpl(`${baseUrl}/colibri/stats`, { signal: AbortSignal.timeout(TIMEOUT_MS) });

        return res.ok ? parseStats(await res.json()) : null;
    } catch {
        return null;
    }
}

export async function setDrain(baseUrl, enabled, fetchImpl = fetch) {
    const res = await fetchImpl(`${baseUrl}/colibri/drain/${enabled ? 'enable' : 'disable'}`, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });

    if (!res.ok) {
        throw new Error(`drain ${enabled ? 'enable' : 'disable'}: HTTP ${res.status}`);
    }
}

export function bridgeUrl(internalIp, port = 8080) {
    return `http://${internalIp}:${port}`;
}
