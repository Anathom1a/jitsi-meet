/**
 * Решения автомасштабирования видеомостов (JVB). Чистая функция без сети: на входе состояние
 * мостов и память прошлых шагов, на выходе список действий. Так её легко проверять тестами.
 *
 * Мосты двух видов:
 *  - постоянные (STATIC_BRIDGES) — JVB на основном сервере, их нагрузка учитывается, но их не трогаем;
 *  - управляемые — машины в облаке, которые автоскейлер сам создаёт, разгружает и удаляет.
 *
 * Нагрузка — stress_level из /colibri/stats JVB (≈1.0 — мост на пределе), среднее по активным мостам.
 * Уменьшение без обрыва встреч: мост переводится в drain (новые конференции на него не идут),
 * машина удаляется, когда на мосту не осталось участников.
 */

/**
 * @typedef {{ stress: number, participants: number, conferences: number, drain: boolean }} BridgeStats
 * @typedef {{ id: string, name: string, status: string, createdAt: number, internalIp: string | null,
 *   stats: BridgeStats | null }} ManagedBridge
 * @typedef {{ url: string, stats: BridgeStats | null }} StaticBridge
 * @typedef {{ highSince: number | null, lowSince: number | null, lastScaleAt: number | null,
 *   unreachableSince: Record<string, number>, drainSince: Record<string, number> }} Memory
 * @typedef {{ type: 'create', reason: string } | { type: 'drain' | 'undrain', id: string, reason: string }
 *   | { type: 'delete', id: string, reason: string }} Action
 */

/** @returns {Memory} */
export function emptyMemory() {
    return { highSince: null, lowSince: null, lastScaleAt: null, unreachableSince: {}, drainSince: {} };
}

const BOOTING = new Set([ 'PROVISIONING', 'STARTING' ]);

/**
 * @param {{ managed: ManagedBridge[], statics: StaticBridge[], now: number, memory: Memory, config: object }} input
 * @returns {{ actions: Action[], memory: Memory, summary: object }}
 */
export function decide({ managed, statics, now, memory, config: c }) {
    const actions = [];
    const mem = {
        ...memory,
        unreachableSince: { ...memory.unreachableSince },
        drainSince: { ...memory.drainSince }
    };
    const toMs = seconds => seconds * 1000;

    const pending = [];
    const active = [];
    const draining = [];
    const deleting = new Set();

    for (const b of managed) {
        if (b.status === 'STOPPING' || b.status === 'DELETING') {
            deleting.add(b.id);
            continue;
        }
        const age = now - b.createdAt;

        if (!b.stats) {
            if (BOOTING.has(b.status) || age < toMs(c.bootGraceSec)) {
                pending.push(b);
                continue;
            }
            mem.unreachableSince[b.id] ??= now;
            if (now - mem.unreachableSince[b.id] >= toMs(c.unhealthyAfterSec)) {
                actions.push({ type: 'delete', id: b.id, reason: 'unreachable' });
                deleting.add(b.id);
            }
            continue;
        }
        delete mem.unreachableSince[b.id];

        if (b.stats.drain) {
            mem.drainSince[b.id] ??= now;
            draining.push(b);
            if (b.stats.participants === 0) {
                actions.push({ type: 'delete', id: b.id, reason: 'drained' });
                deleting.add(b.id);
            } else if (now - mem.drainSince[b.id] >= toMs(c.maxDrainSec)) {
                actions.push({ type: 'delete', id: b.id, reason: 'drain_timeout' });
                deleting.add(b.id);
            }
        } else {
            delete mem.drainSince[b.id];
            active.push(b);
        }
    }

    // Память о мостах, которых больше нет.
    const ids = new Set(managed.map(b => b.id));

    for (const map of [ mem.unreachableSince, mem.drainSince ]) {
        for (const id of Object.keys(map)) {
            if (!ids.has(id) || deleting.has(id)) {
                delete map[id];
            }
        }
    }

    const reachableStatics = statics.filter(s => s.stats);
    const loads = [ ...reachableStatics.map(s => s.stats.stress), ...active.map(b => b.stats.stress) ];
    const load = loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : 0;
    const serving = active.length + pending.length;
    const cooled = mem.lastScaleAt === null || now - mem.lastScaleAt >= toMs(c.cooldownSec);
    const summary = {
        load: Math.round(load * 1000) / 1000,
        active: active.length,
        pending: pending.length,
        draining: draining.length,
        statics: reachableStatics.length
    };

    if (load >= c.scaleUpStress && loads.length) {
        mem.highSince ??= now;
    } else {
        mem.highSince = null;
    }
    if (load <= c.scaleDownStress) {
        mem.lowSince ??= now;
    } else {
        mem.lowSince = null;
    }

    // Минимум управляемых мостов держим всегда, без задержек.
    if (serving < c.minBridges) {
        for (let i = serving; i < c.minBridges; i++) {
            actions.push({ type: 'create', reason: 'min_bridges' });
        }
        mem.lastScaleAt = now;

        return { actions, memory: mem, summary };
    }

    const highLongEnough = mem.highSince !== null && now - mem.highSince >= toMs(c.scaleUpAfterSec);

    if (highLongEnough && cooled && pending.length === 0) {
        // Сначала возвращаем в работу разгружаемый мост с участниками: он уже запущен.
        const revivable = draining
            .filter(b => !deleting.has(b.id))
            .sort((a, b) => b.stats.participants - a.stats.participants)[0];

        if (revivable) {
            actions.push({ type: 'undrain', id: revivable.id, reason: 'high_load' });
            delete mem.drainSince[revivable.id];
        } else if (serving < c.maxBridges) {
            actions.push({ type: 'create', reason: 'high_load' });
        } else {
            return { actions, memory: mem, summary: { ...summary, atMax: true } };
        }
        mem.lastScaleAt = now;
        mem.highSince = null;

        return { actions, memory: mem, summary };
    }

    const lowLongEnough = mem.lowSince !== null && now - mem.lowSince >= toMs(c.scaleDownAfterSec);

    if (lowLongEnough && cooled && pending.length === 0 && active.length > c.minBridges) {
        // Не убираем мост, если без него оставшиеся окажутся близко к порогу роста.
        const total = loads.reduce((a, b) => a + b, 0);
        const projected = total / Math.max(1, loads.length - 1);

        if (projected < c.scaleUpStress * 0.8) {
            const victim = [ ...active ].sort((a, b) =>
                a.stats.participants - b.stats.participants || b.createdAt - a.createdAt)[0];

            actions.push({ type: 'drain', id: victim.id, reason: 'low_load' });
            mem.drainSince[victim.id] = now;
            mem.lastScaleAt = now;
            mem.lowSince = null;
        }
    }

    return { actions, memory: mem, summary };
}
