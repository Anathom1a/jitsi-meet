import { createServer } from 'node:http';

import { loadConfig } from './config.mjs';
import { Scaler } from './scaler.mjs';
import { YandexCloud } from './yandex.mjs';

/**
 * Автоскейлер видеомостов Чусофт встречи. Запуск: `node src/main.mjs` (или Docker-образ из Dockerfile).
 * Раз в INTERVAL_SEC секунд: нагрузка мостов → решение → создание, разгрузка или удаление машин.
 */
const config = loadConfig();
const scaler = new Scaler({ config, cloud: new YandexCloud(config.cloud) });
let stopping = false;
let timer = null;

async function loop() {
    try {
        const { actions, summary } = await scaler.step();

        if (actions.length || process.env.LOG_EVERY_STEP === '1') {
            console.log(JSON.stringify({ step: summary, actions: actions.length }));
        }
    } catch (error) {
        console.error(JSON.stringify({ error: String(error?.message ?? error) }));
    }
    if (!stopping) {
        timer = setTimeout(loop, config.intervalSec * 1000);
    }
}

const server = createServer((req, res) => {
    if (req.url === '/metrics') {
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' }).end(scaler.metrics());
    } else if (req.url === '/healthz') {
        const fresh = scaler.last && Date.now() - scaler.last.at < config.intervalSec * 3000;

        res.writeHead(fresh ? 200 : 503).end(fresh ? 'ok' : 'stale');
    } else {
        res.writeHead(404).end();
    }
});

if (config.metricsPort) {
    server.listen(config.metricsPort);
}

for (const signal of [ 'SIGTERM', 'SIGINT' ]) {
    process.on(signal, () => {
        stopping = true;
        clearTimeout(timer);
        server.close();
    });
}

console.log(JSON.stringify({ started: true, dryRun: config.dryRun, min: config.minBridges, max: config.maxBridges }));
loop();
