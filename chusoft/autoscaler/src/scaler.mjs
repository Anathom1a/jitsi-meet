import { bridgeUrl, fetchStats, setDrain } from './jvb.mjs';
import { decide, emptyMemory } from './policy.mjs';
import { jvbUserData } from './userData.mjs';

/**
 * Один шаг автомасштабирования: собрать состояние, принять решение, выполнить действия.
 * cloud — объект с методами list() / create(userData) / remove(id) (YandexCloud или заглушка в тестах).
 */
export class Scaler {
    constructor({ config, cloud, fetchImpl = fetch, log = console.log, now = () => Date.now() }) {
        this.config = config;
        this.cloud = cloud;
        this.fetch = fetchImpl;
        this.log = log;
        this.now = now;
        this.memory = emptyMemory();
        this.last = null;
    }

    async collect() {
        const instances = await this.cloud.list();
        const managed = await Promise.all(instances.map(async b => ({
            ...b,
            stats: b.internalIp && b.status === 'RUNNING'
                ? await fetchStats(bridgeUrl(b.internalIp, this.config.bridgeApiPort), this.fetch)
                : null
        })));
        const statics = await Promise.all(this.config.staticBridges.map(async url => ({
            url,
            stats: await fetchStats(url, this.fetch)
        })));

        return { managed, statics };
    }

    async step() {
        const { managed, statics } = await this.collect();
        const { actions, memory, summary } = decide({
            managed,
            statics,
            now: this.now(),
            memory: this.memory,
            config: this.config
        });

        this.memory = memory;
        this.last = { at: this.now(), summary, managed, statics, actions };

        for (const action of actions) {
            await this.apply(action, managed);
        }

        return { actions, summary };
    }

    async apply(action, managed) {
        const bridge = 'id' in action ? managed.find(b => b.id === action.id) : null;
        const entry = { action: action.type, reason: action.reason, id: bridge?.id, name: bridge?.name };

        if (this.config.dryRun) {
            this.log(JSON.stringify({ ...entry, dryRun: true }));

            return;
        }
        try {
            if (action.type === 'create') {
                const op = await this.cloud.create(jvbUserData({ ...this.config.jvb, jvbImage: this.config.jvb.image }));

                entry.operation = op?.id;
            } else if (action.type === 'delete') {
                await this.cloud.remove(action.id);
            } else {
                await setDrain(bridgeUrl(bridge.internalIp, this.config.bridgeApiPort), action.type === 'drain', this.fetch);
            }
            this.log(JSON.stringify(entry));
        } catch (error) {
            this.log(JSON.stringify({ ...entry, error: String(error?.message ?? error) }));
        }
    }

    /** Метрики в формате Prometheus. */
    metrics() {
        const s = this.last?.summary ?? {};
        const lines = [
            '# HELP chusoft_autoscaler_load Средний stress_level активных видеомостов',
            '# TYPE chusoft_autoscaler_load gauge',
            `chusoft_autoscaler_load ${s.load ?? 0}`,
            '# HELP chusoft_autoscaler_bridges Видеомосты по состоянию',
            '# TYPE chusoft_autoscaler_bridges gauge',
            `chusoft_autoscaler_bridges{state="active"} ${s.active ?? 0}`,
            `chusoft_autoscaler_bridges{state="pending"} ${s.pending ?? 0}`,
            `chusoft_autoscaler_bridges{state="draining"} ${s.draining ?? 0}`,
            `chusoft_autoscaler_bridges{state="static"} ${s.statics ?? 0}`,
            '# HELP chusoft_autoscaler_last_step_timestamp_seconds Время последнего успешного шага',
            '# TYPE chusoft_autoscaler_last_step_timestamp_seconds gauge',
            `chusoft_autoscaler_last_step_timestamp_seconds ${this.last ? Math.floor(this.last.at / 1000) : 0}`
        ];

        return `${lines.join('\n')}\n`;
    }
}
