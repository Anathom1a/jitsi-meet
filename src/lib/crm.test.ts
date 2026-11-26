import { inflateSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import {
  amoWidgetZip,
  bitrixInstallHtml,
  bitrixPlacementHtml,
  connectAmoCrm,
  connectBitrix24,
  createCrmMeeting,
  listCrmConnections,
  notifyCrmAboutRecording,
  parseAmoHost,
  parseBitrixWebhook,
  parseCrmEntity,
} from "./crm";
import { type Db, openDb } from "./db";
import { DAY_MS } from "./subscription";
import { createUser, type User } from "./users";
import { crc32 } from "./zip";

const config = {
  appUrl: "https://my.chusoft.ru",
  meetUrl: "https://meet.chusoft.ru",
  graceDays: 3,
  dataEncryptionKey: "ab".repeat(32),
} as AppConfig;
const NOW = new Date("2026-12-01T09:00:00Z");
const WEBHOOK = "https://romashka.bitrix24.ru/rest/1/abcd1234efgh5678/";

let db: Db;
let user: User;
let calls: { url: string; init?: RequestInit }[];

function fakeFetch(handler: (url: string, init?: RequestInit) => { status?: number; body: unknown }): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const { status = 200, body } = handler(url, init);

    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

const crmOk = fakeFetch(url => ({ body: url.endsWith("scope.json") ? { result: ["crm", "user"] } : { result: 1, _embedded: {} } }));

async function subscribe(planId: string) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id`,
    [user.id, planId, new Date(Date.now() + 30 * DAY_MS)],
  );
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  user = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  calls = [];
});

afterEach(async () => {
  await db.close();
});

describe("CRM integrations", () => {
  it("parses Bitrix24 webhooks and amoCRM accounts safely", () => {
    expect(parseBitrixWebhook(`${WEBHOOK}crm.deal.list.json`)).toEqual({ base: WEBHOOK, host: "romashka.bitrix24.ru" });
    expect(parseBitrixWebhook("http://romashka.bitrix24.ru/rest/1/abcd1234efgh5678/")).toBeNull();
    expect(parseBitrixWebhook("https://127.0.0.1/rest/1/abcd1234efgh5678/")).toBeNull();
    expect(parseBitrixWebhook("https://localhost/rest/1/abcd1234efgh5678/")).toBeNull();
    expect(parseAmoHost("romashka")).toBe("romashka.amocrm.ru");
    expect(parseAmoHost("https://Romashka.kommo.com/leads")).toBe("romashka.kommo.com");
    expect(parseAmoHost("evil.example.com")).toBeNull();
    expect(parseCrmEntity("bitrix24", "deal", "15")).toEqual({ type: "deal", id: "15" });
    expect(parseCrmEntity("amocrm", "deal", "15")).toBeNull();
    expect(parseCrmEntity("bitrix24", "deal", "1; drop")).toBeNull();
  });

  it("connects Bitrix24 and amoCRM after checking the key; secrets are encrypted", async () => {
    expect(await connectBitrix24(db, config, user.id, WEBHOOK, crmOk, NOW)).toEqual({ ok: false, error: "plan_required" });
    await subscribe("pro");
    expect(await connectBitrix24(db, config, user.id, WEBHOOK, fakeFetch(() => ({ body: { result: ["user"] } })), NOW))
      .toEqual({ ok: false, error: "scope" });
    expect(await connectBitrix24(db, config, user.id, WEBHOOK, fakeFetch(() => ({ status: 401, body: {} })), NOW))
      .toEqual({ ok: false, error: "token" });
    expect(await connectBitrix24(db, config, user.id, WEBHOOK, crmOk, NOW)).toEqual({ ok: true });
    expect(await connectAmoCrm(db, config, user.id, { account: "romashka", token: "x".repeat(40) }, crmOk, NOW)).toEqual({ ok: true });
    expect(calls.at(-1)).toMatchObject({ url: "https://romashka.amocrm.ru/api/v4/account" });
    expect((calls.at(-1)!.init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${"x".repeat(40)}`);

    expect((await listCrmConnections(db, user.id)).map(c => c.kind)).toEqual(["amocrm", "bitrix24"]);
    const stored = await db.query<{ s: string }>("SELECT secret_sealed AS s FROM crm_connections");

    expect(stored.every(r => !r.s.includes("abcd1234") && !r.s.includes("xxxx"))).toBe(true);
  });

  it("creates a meeting from a card, comments it, then sends recording and summary", async () => {
    await subscribe("business");
    await connectBitrix24(db, config, user.id, WEBHOOK, crmOk, NOW);
    await connectAmoCrm(db, config, user.id, { account: "romashka", token: "t".repeat(40) }, crmOk, NOW);
    const [amo, bitrix] = await listCrmConnections(db, user.id);

    calls = [];
    const { room, commented } = await createCrmMeeting(db, config, user.id, bitrix, { type: "deal", id: "15" }, crmOk, NOW);

    expect(commented).toBe(true);
    expect(calls[0].url).toBe(`${WEBHOOK}crm.timeline.comment.add.json`);
    const fields = JSON.parse(String(calls[0].init!.body)).fields;

    expect(fields).toMatchObject({ ENTITY_ID: 15, ENTITY_TYPE: "deal" });
    expect(fields.COMMENT).toContain(`https://meet.chusoft.ru/${room}`);
    // запись встречи достанется организатору
    expect(await db.query("SELECT 1 FROM organizer_rooms WHERE room = $1 AND user_id = $2", [room, user.id])).toHaveLength(1);

    await createCrmMeeting(db, config, user.id, amo, { type: "lead", id: "77" }, crmOk, NOW);
    expect(calls[1].url).toBe("https://romashka.amocrm.ru/api/v4/leads/77/notes");
    expect(JSON.parse(String(calls[1].init!.body))[0]).toMatchObject({ note_type: "common" });

    calls = [];
    expect(await notifyCrmAboutRecording(db, config, room, { kind: "recording" }, crmOk)).toBe(1);
    expect(await notifyCrmAboutRecording(db, config, room, { kind: "summary", summary: "## Кратко\nДоговорились" }, crmOk)).toBe(1);
    expect(JSON.parse(String(calls[1].init!.body)).fields.COMMENT).toContain("Договорились");
    expect(await notifyCrmAboutRecording(db, config, "unknown-room", { kind: "recording" }, crmOk)).toBe(0);

    // ошибка CRM не мешает встрече
    const failed = await createCrmMeeting(db, config, user.id, bitrix, { type: "deal", id: "16" },
      fakeFetch(() => ({ status: 400, body: { error: "OWNER_NOT_FOUND" } })), NOW);

    expect(failed.commented).toBe(false);
  });

  it("renders Bitrix24 install and placement pages", () => {
    const install = bitrixInstallHtml(config, { publicId: "0123456789abcdef" });

    expect(install).toContain("//api.bitrix24.tech/api/v1/");
    expect(install).toContain("CRM_DEAL_DETAIL_TOOLBAR");
    expect(install).toContain("BX24.installFinish()");
    expect(install).toContain("https://my.chusoft.ru/crm/bitrix24/0123456789abcdef/placement");

    const placement = bitrixPlacementHtml(config, { publicId: "0123456789abcdef" }, "CRM_DEAL_DETAIL_TOOLBAR", "{\"ID\":\"8061\"}");

    expect(placement).toContain("https://my.chusoft.ru/crm/create?c=0123456789abcdef&amp;type=deal&amp;id=8061".replace(/&amp;/g, "&"));
    expect(bitrixPlacementHtml(config, { publicId: "0123456789abcdef" }, "CRM_DEAL_DETAIL_TOOLBAR", "{\"ID\":\"<x>\"}"))
      .not.toContain("crm/create");
  });

  it("builds a valid amoCRM widget archive", () => {
    const zip = amoWidgetZip(config, { publicId: "0123456789abcdef" });
    const files = new Map<string, Buffer>();
    let offset = 0;

    while (zip.readUInt32LE(offset) === 0x04034b50) {
      const crc = zip.readUInt32LE(offset + 14);
      const size = zip.readUInt32LE(offset + 18);
      const nameLength = zip.readUInt16LE(offset + 26);
      const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
      const data = zip.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);

      expect(crc32(data)).toBe(crc);
      files.set(name, data);
      offset += 30 + nameLength + size;
    }
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect([...files.keys()]).toEqual(expect.arrayContaining(["manifest.json", "script.js", "i18n/ru.json", "images/logo_min.png"]));
    const manifest = JSON.parse(files.get("manifest.json")!.toString("utf8"));

    expect(manifest.locations).toEqual(["lcard-1"]);
    expect(manifest.widget.interface_version).toBe(2);
    expect(files.get("script.js")!.toString("utf8")).toContain("https://my.chusoft.ru/crm/create?c=0123456789abcdef&type=lead&id=");

    // PNG нужного размера и корректный поток данных
    const png = files.get("images/logo_min.png")!;

    expect(png.readUInt32BE(16)).toBe(84);
    expect(png.readUInt32BE(20)).toBe(84);
    const idatLength = png.readUInt32BE(33);

    expect(inflateSync(png.subarray(41, 41 + idatLength)).length).toBe(84 * (1 + 84 * 3));
  });
});
