import { jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "./accountDeletion";
import type { AppConfig } from "./config";
import type { ServerFeature } from "./plans";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { validateRoomName } from "./personalRooms";
import { DAY_MS } from "./subscription";
import { createUser, markEmailVerified, type User } from "./users";
import {
  addSpeaker,
  createWebinar,
  deleteWebinar,
  getWebinarByRoom,
  joinWebinar,
  listWebinars,
  MAX_SPEAKERS,
  parseSpeakers,
  removeSpeaker,
  viewerUrl,
  webinarRole,
} from "./webinars";

const config = {
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  jwtAppId: "chusoft-meet",
  jwtAppSecret: "test-secret-test-secret-test-secret",
  meetTokenTtlSec: 86400,
  appUrl: "https://my.chusoft.ru",
  graceDays: 3,
  periodDays: 30,
  serverFeatures: [] as ServerFeature[],
} as AppConfig;

const NOW = new Date("2026-11-25T10:00:00Z");

let db: Db;
let mailer: DevMailer;
let owner: User;
let anna: User;

async function subscribe(userId: string, planId: string, endsInDays = 30) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, current_period_end = EXCLUDED.current_period_end`,
    [userId, planId, new Date(NOW.getTime() + endsInDays * DAY_MS)],
  );
}

async function claims(url: string) {
  const token = new URL(url).searchParams.get("jwt")!;
  const { payload } = await jwtVerify(token, new TextEncoder().encode(config.jwtAppSecret), { currentDate: NOW });

  return payload as { room: string; context: Record<string, Record<string, unknown>> };
}

async function newWebinar(speakers = "anna@example.ru") {
  const result = await createWebinar(db, config, mailer, owner, { title: "Запуск", startsAt: "2026-12-01T12:00", speakers }, NOW);

  if (!("webinar" in result)) {
    throw new Error(result.error);
  }

  return result.webinar;
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  owner = (await createUser(db, { email: "boss@example.ru", name: "Босс", password: "secret123" }))!;
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("webinars", () => {
  it("only the Business plan creates webinars; input is validated", async () => {
    const input = { title: "Запуск" };

    expect(await createWebinar(db, config, mailer, owner, input, NOW)).toEqual({ error: "plan_required" });
    await subscribe(owner.id, "pro");
    expect(await createWebinar(db, config, mailer, owner, input, NOW)).toEqual({ error: "plan_required" });
    await subscribe(owner.id, "business");
    expect(await createWebinar(db, config, mailer, owner, { title: " " }, NOW)).toEqual({ error: "title" });
    expect(await createWebinar(db, config, mailer, owner, { title: "x", startsAt: "завтра" }, NOW)).toEqual({ error: "starts_at" });
    expect(await createWebinar(db, config, mailer, owner, { title: "x", startsAt: "2026-11-01T10:00" }, NOW))
      .toEqual({ error: "starts_at" });
    expect(await createWebinar(db, config, mailer, owner, { title: "x", speakers: "nope" }, NOW)).toEqual({ error: "speakers" });
  });

  it("creates a vebinar- room, stores speakers and emails them", async () => {
    await subscribe(owner.id, "business");
    const webinar = await newWebinar("Anna@Example.ru, oleg@example.ru; anna@example.ru, boss@example.ru");

    expect(webinar.room).toMatch(/^vebinar-[0-9a-f]{12}$/);
    expect(webinar).toMatchObject({ title: "Запуск", ownerName: "Босс", ownerUserId: owner.id });
    expect(webinar.startsAt?.toISOString()).toBe("2026-12-01T09:00:00.000Z");
    expect(webinar.speakers).toEqual(["anna@example.ru", "boss@example.ru", "oleg@example.ru"]);
    // ведущему письмо спикера не отправляется
    expect(mailer.outbox.map(m => m.to).sort()).toEqual(["anna@example.ru", "oleg@example.ru"]);
    expect(mailer.outbox[0].subject).toContain("Вы спикер вебинара «Запуск»");
    expect(mailer.outbox[0].text).toContain(`https://my.chusoft.ru/webinar/${webinar.room}`);
    expect(await listWebinars(db, owner.id)).toHaveLength(1);
    expect(viewerUrl(config, webinar.room)).toBe(`https://meet.chusoft.ru/${webinar.room}#config.preferVisitor=true`);
  });

  it("roles: host, verified speaker, unverified speaker, viewer", async () => {
    await subscribe(owner.id, "business");
    const webinar = await newWebinar();
    const oleg = (await createUser(db, { email: "oleg@example.ru", name: "Олег", password: "secret123" }))!;

    expect(webinarRole(webinar, owner)).toBe("host");
    expect(webinarRole(webinar, anna)).toBe("speaker_unverified");
    expect(webinarRole(webinar, { ...anna, emailVerified: true })).toBe("speaker");
    expect(webinarRole(webinar, oleg)).toBe("viewer");
    expect(webinarRole(webinar, null)).toBe("viewer");
  });

  it("issues webinar tokens: host is moderator, speaker gets the owner's plan", async () => {
    await subscribe(owner.id, "business");
    const webinar = await newWebinar();

    const host = await joinWebinar(db, config, webinar, owner, NOW);

    expect(host).toMatchObject({ role: "host" });
    const hostClaims = await claims((host as { url: string }).url);

    expect(hostClaims.room).toBe(webinar.room);
    expect(hostClaims.context.chusoft_webinar).toEqual({ role: "host" });
    expect(hostClaims.context.user.moderator).toBe("true");
    expect(hostClaims.context.features.webinar).toBe("true");

    expect(await joinWebinar(db, config, webinar, anna, NOW)).toEqual({ error: "unverified" });
    await markEmailVerified(db, anna.id);
    const speaker = await joinWebinar(db, config, webinar, { ...anna, emailVerified: true }, NOW);
    const speakerClaims = await claims((speaker as { url: string }).url);

    expect(speakerClaims.context.chusoft_webinar).toEqual({ role: "speaker" });
    expect(speakerClaims.context.user.moderator).toBe("false");
    expect(speakerClaims.context.plan.name).toBe("business"); // у Анны своего тарифа нет

    expect(await joinWebinar(db, config, webinar, null, NOW))
      .toEqual({ role: "viewer", url: viewerUrl(config, webinar.room) });
  });

  it("an expired owner plan closes the main room", async () => {
    await subscribe(owner.id, "business");
    const webinar = await newWebinar();

    await subscribe(owner.id, "business", -10);
    expect(await joinWebinar(db, config, webinar, owner, NOW)).toEqual({ error: "plan_required" });
  });

  it("speaker management is owner-only and limited", async () => {
    await subscribe(owner.id, "business");
    const webinar = await newWebinar("");

    expect(await addSpeaker(db, config, mailer, anna, webinar.room, "x@example.ru")).toEqual({ error: "not_found" });
    expect(await addSpeaker(db, config, mailer, owner, webinar.room, "a@b")).toEqual({ error: "speakers" });
    expect(await addSpeaker(db, config, mailer, owner, webinar.room, "a@example.ru, b@example.ru")).toEqual({ error: "speakers" });
    for (let i = 0; i < MAX_SPEAKERS; i++) {
      expect(await addSpeaker(db, config, mailer, owner, webinar.room, `s${i}@example.ru`)).toEqual({ added: true });
    }
    expect(await addSpeaker(db, config, mailer, owner, webinar.room, "s0@example.ru")).toEqual({ added: true });
    expect(await addSpeaker(db, config, mailer, owner, webinar.room, "extra@example.ru")).toEqual({ error: "speakers" });
    expect(await removeSpeaker(db, anna, webinar.room, "s0@example.ru")).toBe(false);
    expect(await removeSpeaker(db, owner, webinar.room, "S0@example.ru")).toBe(true);
    expect((await getWebinarByRoom(db, webinar.room))?.speakers).toHaveLength(MAX_SPEAKERS - 1);

    expect(await deleteWebinar(db, anna, webinar.room)).toBe(false);
    expect(await deleteWebinar(db, owner, webinar.room)).toBe(true);
    expect(await getWebinarByRoom(db, webinar.room)).toBeNull();
  });

  it("parses speakers and reserves the room prefix", () => {
    expect(parseSpeakers(" a@example.ru,\nB@example.ru ")).toEqual({ emails: ["a@example.ru", "b@example.ru"] });
    expect(parseSpeakers("")).toEqual({ emails: [] });
    expect(parseSpeakers(Array.from({ length: MAX_SPEAKERS + 1 }, (_, i) => `u${i}@example.ru`).join(","))).toEqual({ error: "speakers" });
    expect(validateRoomName("vebinar-test")).toEqual({ error: "reserved" });
  });

  it("account deletion removes own webinars and the speaker email", async () => {
    await subscribe(owner.id, "business");
    const webinar = await newWebinar();

    await deleteAccount(db, undefined, config, anna, "secret123");
    expect((await getWebinarByRoom(db, webinar.room))?.speakers).toEqual([]);
    await deleteAccount(db, undefined, config, owner, "secret123");
    expect(await getWebinarByRoom(db, webinar.room)).toBeNull();
  });
});
