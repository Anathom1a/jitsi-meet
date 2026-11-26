import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { recordOrganizerRoom } from "./branding";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { parseServerFeatures } from "./plans";
import {
  deleteRecording,
  expireUserRecordings,
  getRecording,
  listRecordings,
  pruneRecordings,
  registerRecording,
} from "./recordings";
import { presignUrl, signQuery } from "./s3";
import { DAY_MS } from "./subscription";
import { processNextSummary, SUMMARY_MAX_ATTEMPTS } from "./summary";
import { createUser, type User } from "./users";

const NOW = new Date("2026-11-26T10:00:00Z");

const config = {
  appUrl: "https://my.chusoft.ru",
  meetUrl: "https://meet.chusoft.ru",
  graceDays: 3,
  periodDays: 30,
  serverFeatures: parseServerFeatures("recording,summary"),
  s3: {
    endpoint: "https://storage.yandexcloud.net",
    region: "ru-central1",
    bucket: "chusoft-rec",
    accessKeyId: "AKID",
    secretAccessKey: "SECRET",
  },
  transcribe: { url: "https://asr.local/v1", apiKey: "", model: "whisper-1" },
  summarize: { url: "https://llm.local/v1", apiKey: "key", model: "yandexgpt" },
} as AppConfig;

let db: Db;
let boss: User;
let mailer: DevMailer;

async function subscribe(userId: string, planId: string) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)`,
    [userId, planId, new Date(NOW.getTime() + 30 * DAY_MS)],
  );
}

const upload = (key = "recordings/planerka/2026-11-26_10-00-00.mp4") => ({
  room: "planerka",
  key,
  audio_key: key.replace(/\.mp4$/, ".ogg"),
  size_bytes: 52_428_800,
  duration_sec: 1800,
  started_at: Math.floor(NOW.getTime() / 1000) - 1800,
});

/** Подменный fetch: хранилище, распознавание и языковая модель. */
function fakeFetch(handlers: { asr?: () => Response; llm?: () => Response } = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    calls.push({ url, method, body: init?.body });
    if (url.startsWith("https://storage.yandexcloud.net/")) {
      return method === "DELETE" ? new Response(null, { status: 204 }) : new Response(new Uint8Array(1024));
    }
    if (url === "https://asr.local/v1/audio/transcriptions") {
      return handlers.asr?.() ?? new Response("Обсудили релиз. Иван выпустит версию в пятницу.");
    }
    if (url === "https://llm.local/v1/chat/completions") {
      return (
        handlers.llm?.() ??
        Response.json({ choices: [{ message: { content: "## Кратко\nРелиз в пятницу.\n## Задачи\n- Иван: выпустить версию" } }] })
      );
    }

    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;

  return { impl, calls };
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  boss = (await createUser(db, { email: "boss@example.ru", name: "Босс", password: "secret123" }))!;
  mailer = new DevMailer();
});

afterEach(async () => {
  await db.close();
});

describe("s3 presigning", () => {
  it("matches the AWS Signature V4 reference example", () => {
    const query = signQuery({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      expiresSec: 86400,
      now: new Date("2013-05-24T00:00:00Z"),
    });

    expect(query).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });

  it("builds path-style URLs with a download name", () => {
    const url = new URL(presignUrl(config.s3, "GET", "recordings/a b.mp4", { now: NOW, downloadName: "встреча.mp4" }));

    expect(url.origin + url.pathname).toBe("https://storage.yandexcloud.net/chusoft-rec/recordings/a%20b.mp4");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("response-content-disposition")).toBe("attachment; filename*=UTF-8''%D0%B2%D1%81%D1%82%D1%80%D0%B5%D1%87%D0%B0.mp4");
  });
});

describe("recordings", () => {
  it("gives the recording to the room organizer with the plan retention and mails them", async () => {
    await subscribe(boss.id, "business");
    await recordOrganizerRoom(db, "planerka", boss.id, NOW);
    const result = await registerRecording(db, config, mailer, upload(), NOW);

    expect(result).toMatchObject({ owner: boss.id, created: true });
    const [rec] = await listRecordings(db, boss.id);

    expect(rec).toMatchObject({ room: "planerka", durationSec: 1800, sizeBytes: 52_428_800, summaryStatus: "pending" });
    expect(rec.expiresAt.getTime() - NOW.getTime()).toBe(90 * DAY_MS);
    expect(mailer.outbox[0]).toMatchObject({ to: "boss@example.ru", subject: "Запись встречи planerka готова" });
    // повтор от сервера записи не создаёт дубль
    expect((await registerRecording(db, config, mailer, upload(), NOW)).created).toBe(false);
    expect(await listRecordings(db, boss.id)).toHaveLength(1);
  });

  it("skips the summary when the plan or the server does not include it", async () => {
    await subscribe(boss.id, "pro");
    await recordOrganizerRoom(db, "planerka", boss.id, NOW);
    await registerRecording(db, config, mailer, upload(), NOW);
    const [rec] = await listRecordings(db, boss.id);

    expect(rec.summaryStatus).toBeNull();
    expect(rec.expiresAt.getTime() - NOW.getTime()).toBe(30 * DAY_MS);
  });

  it("keeps recordings of unknown rooms for a week without an owner", async () => {
    const result = await registerRecording(db, config, mailer, upload("recordings/x/1.mp4"), NOW);

    expect(result.owner).toBeNull();
    expect(mailer.outbox).toHaveLength(0);
    const { impl, calls } = fakeFetch();

    expect(await pruneRecordings(db, config, new Date(NOW.getTime() + 6 * DAY_MS), impl)).toBe(0);
    expect(await pruneRecordings(db, config, new Date(NOW.getTime() + 7 * DAY_MS), impl)).toBe(1);
    expect(calls.map((c) => c.method)).toEqual(["DELETE", "DELETE"]);
  });

  it("deletes only own recordings, together with the files", async () => {
    await recordOrganizerRoom(db, "planerka", boss.id, NOW);
    const { id } = await registerRecording(db, config, mailer, upload(), NOW);
    const other = (await createUser(db, { email: "x@example.ru", name: "X", password: "secret123" }))!;
    const { impl, calls } = fakeFetch();

    expect(await deleteRecording(db, config, other.id, id, impl)).toBe(false);
    expect(await deleteRecording(db, config, boss.id, id, impl)).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/chusoft-rec/recordings/planerka/2026-11-26_10-00-00.mp4",
      "/chusoft-rec/recordings/planerka/2026-11-26_10-00-00.ogg",
    ]);
    expect(await getRecording(db, boss.id, id)).toBeNull();
  });

  it("expires recordings on account deletion", async () => {
    await recordOrganizerRoom(db, "planerka", boss.id, NOW);
    await registerRecording(db, config, mailer, upload(), NOW);
    await expireUserRecordings(db, boss.id, NOW);

    expect(await pruneRecordings(db, config, NOW, fakeFetch().impl)).toBe(1);
  });
});

describe("summaries", () => {
  beforeEach(async () => {
    await subscribe(boss.id, "business");
    await recordOrganizerRoom(db, "planerka", boss.id, NOW);
    await registerRecording(db, config, mailer, upload(), NOW);
  });

  it("transcribes the audio track, summarizes it and mails the organizer", async () => {
    const { impl, calls } = fakeFetch();
    const result = await processNextSummary(db, config, mailer, impl, NOW);

    expect(result?.status).toBe("done");
    const [rec] = await listRecordings(db, boss.id);

    expect(rec.summary).toContain("Релиз в пятницу");
    expect(rec.transcript).toContain("Иван выпустит версию");
    expect(new URL(calls[0].url).pathname).toBe("/chusoft-rec/recordings/planerka/2026-11-26_10-00-00.ogg");
    const form = calls[1].body as FormData;

    expect(form.get("language")).toBe("ru");
    expect(mailer.outbox[0]).toMatchObject({ subject: "Конспект встречи planerka" });
    // очередь пуста
    expect(await processNextSummary(db, config, mailer, impl, NOW)).toBeNull();
  });

  it("retries failures and gives up after the attempt limit", async () => {
    const { impl } = fakeFetch({ llm: () => new Response("busy", { status: 503 }) });

    for (let i = 1; i < SUMMARY_MAX_ATTEMPTS; i++) {
      expect((await processNextSummary(db, config, mailer, impl, NOW))?.status).toBe("pending");
    }
    expect((await processNextSummary(db, config, mailer, impl, NOW))?.status).toBe("failed");
    expect(await processNextSummary(db, config, mailer, impl, NOW)).toBeNull();
    expect((await listRecordings(db, boss.id))[0].summaryError).toBe("Не удалось составить конспект");
  });

  it("does nothing while the summary is off on the server", async () => {
    const off = { ...config, serverFeatures: parseServerFeatures("recording") };

    expect(await processNextSummary(db, off, mailer, fakeFetch().impl, NOW)).toBeNull();
  });
});
