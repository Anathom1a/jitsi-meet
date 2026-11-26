import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decide, emptyMemory } from '../src/policy.mjs';

const config = {
    minBridges: 0,
    maxBridges: 3,
    scaleUpStress: 0.6,
    scaleDownStress: 0.25,
    scaleUpAfterSec: 120,
    scaleDownAfterSec: 900,
    cooldownSec: 300,
    bootGraceSec: 600,
    unhealthyAfterSec: 300,
    maxDrainSec: 3600
};
const T0 = 1_800_000_000_000;
const MIN = 60_000;

const stats = (stress, participants = 10, drain = false) => ({ stress, participants, conferences: 1, drain });
const bridge = (id, s, { createdAt = T0 - 3600_000, status = 'RUNNING' } = {}) =>
    ({ id, name: id, status, createdAt, internalIp: `10.0.0.${id.length}`, stats: s });
const statik = s => ({ url: 'http://jvb:8080', stats: s });

/** Прогоняет шаги с одинаковым состоянием и возвращает действия последнего шага. */
function run(steps, input) {
    let memory = input.memory ?? emptyMemory();
    let result;

    for (const at of steps) {
        result = decide({ managed: [], statics: [], config, ...input, now: at, memory });
        memory = result.memory;
    }

    return result;
}

test('scales up only after sustained high load', () => {
    const input = { statics: [ statik(stats(0.8)) ] };

    assert.deepEqual(run([ T0 ], input).actions, []);
    assert.deepEqual(run([ T0, T0 + MIN ], input).actions, []);
    assert.deepEqual(run([ T0, T0 + MIN, T0 + 2 * MIN ], input).actions, [ { type: 'create', reason: 'high_load' } ]);
    // скачок нагрузки сбрасывает отсчёт
    let memory = run([ T0 ], input).memory;

    memory = decide({ managed: [], statics: [ statik(stats(0.3)) ], config, now: T0 + MIN, memory }).memory;
    assert.deepEqual(decide({ managed: [], statics: input.statics, config, now: T0 + 2 * MIN, memory }).actions, []);
});

test('a booting bridge counts as capacity and blocks another scale-up', () => {
    const booting = bridge('new', null, { createdAt: T0 - MIN, status: 'PROVISIONING' });
    const result = run([ T0, T0 + 5 * MIN ], { statics: [ statik(stats(0.9)) ], managed: [ booting ] });

    assert.deepEqual(result.actions, []);
    assert.equal(result.summary.pending, 1);
});

test('respects cooldown and the maximum', () => {
    const memory = { ...emptyMemory(), lastScaleAt: T0 - MIN };
    const hot = { statics: [ statik(stats(0.9)) ] };

    assert.deepEqual(run([ T0, T0 + 3 * MIN ], { ...hot, memory }).actions, []);
    const full = [ bridge('a', stats(0.9)), bridge('b', stats(0.9)), bridge('c', stats(0.9)) ];
    const result = run([ T0, T0 + 3 * MIN ], { ...hot, managed: full });

    assert.deepEqual(result.actions, []);
    assert.equal(result.summary.atMax, true);
});

test('undrains a draining bridge instead of creating a new one', () => {
    const draining = bridge('d', stats(0.1, 4, true));
    const result = run([ T0, T0 + 3 * MIN ], { statics: [ statik(stats(0.9)) ], managed: [ draining ] });

    assert.deepEqual(result.actions, [ { type: 'undrain', id: 'd', reason: 'high_load' } ]);
});

test('drains the emptiest bridge after sustained low load, never statics', () => {
    const managed = [ bridge('aa', stats(0.1, 8)), bridge('bbb', stats(0.1, 2)) ];
    const input = { statics: [ statik(stats(0.1)) ], managed };

    assert.deepEqual(run([ T0, T0 + 10 * MIN ], input).actions, []);
    assert.deepEqual(run([ T0, T0 + 15 * MIN ], input).actions, [ { type: 'drain', id: 'bbb', reason: 'low_load' } ]);
    // без управляемых мостов разгружать нечего
    assert.deepEqual(run([ T0, T0 + 15 * MIN ], { statics: input.statics }).actions, []);
});

test('keeps a bridge if the rest would get close to the scale-up threshold', () => {
    const managed = [ bridge('a', stats(0.25)) ];
    const result = run([ T0, T0 + 20 * MIN ], { statics: [ statik(stats(0.25)) ], managed });

    // (0.25 + 0.25) / 1 = 0.5 ≥ 0.6 × 0.8
    assert.deepEqual(result.actions, []);
});

test('deletes a drained bridge once empty or after the drain timeout', () => {
    assert.deepEqual(run([ T0 ], { managed: [ bridge('a', stats(0, 0, true)) ] }).actions,
        [ { type: 'delete', id: 'a', reason: 'drained' } ]);
    const busy = { managed: [ bridge('a', stats(0.1, 3, true)) ] };

    assert.deepEqual(run([ T0, T0 + 30 * MIN ], busy).actions, []);
    assert.deepEqual(run([ T0, T0 + 61 * MIN ], busy).actions, [ { type: 'delete', id: 'a', reason: 'drain_timeout' } ]);
});

test('replaces bridges that stay unreachable after boot', () => {
    const dead = { statics: [ statik(stats(0.1)) ], managed: [ bridge('a', null) ] };

    assert.deepEqual(run([ T0, T0 + 4 * MIN ], dead).actions, []);
    assert.deepEqual(run([ T0, T0 + 5 * MIN ], dead).actions, [ { type: 'delete', id: 'a', reason: 'unreachable' } ]);
    // в пределах времени загрузки — это не авария
    const young = { managed: [ bridge('a', null, { createdAt: T0 - MIN }) ] };

    assert.equal(run([ T0, T0 + 5 * MIN ], young).summary.pending, 1);
});

test('keeps the minimum number of managed bridges', () => {
    const result = run([ T0 ], { managed: [ bridge('a', stats(0)) ], config: { ...config, minBridges: 3 } });

    assert.deepEqual(result.actions.map(a => a.type), [ 'create', 'create' ]);
    // и не разгружает ниже минимума
    const low = run([ T0, T0 + 20 * MIN ], {
        managed: [ bridge('a', stats(0)), bridge('b', stats(0)) ],
        config: { ...config, minBridges: 2 }
    });

    assert.deepEqual(low.actions, []);
});

test('forgets bridges that disappeared', () => {
    const memory = { ...emptyMemory(), unreachableSince: { gone: T0 }, drainSince: { gone2: T0 } };
    const result = run([ T0 ], { memory });

    assert.deepEqual(result.memory.unreachableSince, {});
    assert.deepEqual(result.memory.drainSince, {});
});
