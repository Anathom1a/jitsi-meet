import { decodeJwt } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { open, seal } from "./secretBox";
import { DAY_MS } from "./subscription";
import {
  accessWebinar,
  attendanceCsv,
  attendanceReport,
  processTicketPayment,
  registerForWebinar,
  registrationState,
  resendTicketLink,
  saveTicketShop,
  type ShopGatewayFactory,
  sendTicketReminders,
} from "./tickets";
import { createUser, type User } from "./users";
import { createWebinar, getWebinarByRoom, type Webinar } from "./webinars";
import { MockGateway, YooKassaError } from "./yookassa";

const config = {
  appUrl: "https://my.chusoft.ru",
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  jwtAppId: "chusoft-meet",
  jwtAppSecret: "test-secret-test-secret-test-secret",
  meetTokenTtlSec: 3600,
  graceDays: 3,
  periodDays: 30,
  serverFeatures: [],
  dataEncryptionKey: "0".repeat(63) + "1",
} as unknown as AppConfig;
const NOW = new Date("2026-12-01T09:00:00Z");

let db: Db;
let mailer: DevMailer;
let owner: User;
let gateway: MockGateway;
const factory: ShopGatewayFactory = () => gateway;
const load = (room: string) => getWebinarByRoom(db, room);

async function subscribe(userId: string, planId: string) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id`,
    [userId, planId, new Date(Date.now() + 30 * DAY_MS)],
  );
}

async function webinar(paid: boolean, ticketLimit = ""): Promise<Webinar> {
  const result = await createWebinar(db, config, undefined, owner, {
    title: "Запуск продукта",
    startsAt: "2026-12-02T12:00",
    paid,
    priceRub: paid ? "990" : "",
    ticketLimit,
  }, NOW);

  if ("error" in result) {
    throw new Error(result.error);
  }

  return result.webinar;
}

function linkToken(to: string): string {
  return mailer.outbox.find(m => m.to === to)!.text.match(/\/w\/t\/([A-Za-z0-9_-]{32})/)![1];
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  gateway = new MockGateway(config.appUrl);
  owner = (await createUser(db, { email: "boss@example.ru", name: "Босс", password: "secret123" }))!;
  await subscribe(owner.id, "business");
});

afterEach(async () => {
  await db.close();
});

describe("secret box", () => {
  it("encrypts and authenticates", () => {
    const sealed = seal(config.dataEncryptionKey, "live_secret");

    expect(sealed).not.toContain("live_secret");
    expect(open(config.dataEncryptionKey, sealed)).toBe("live_secret");
    expect(() => open("1".repeat(64), sealed)).toThrow();
  });
});

describe("webinar registration", () => {
  it("free webinar: registration, personal link, attendance and resend", async () => {
    const w = await webinar(false);

    expect(w.room).toMatch(/^vebinar-[0-9a-f]{12}$/);
    const result = await registerForWebinar(db, config, mailer, w, { name: "Анна", email: "Anna@Example.ru" }, factory, NOW);

    expect(result).toMatchObject({ ok: true, kind: "registered" });
    expect(await registerForWebinar(db, config, mailer, w, { name: "Анна", email: "anna@example.ru" }, factory, NOW))
      .toMatchObject({ ok: false, field: "email" });

    const token = linkToken("anna@example.ru");
    // до начала больше чем за 30 минут вход не считается посещением
    expect(await accessWebinar(db, config, token, load, NOW)).toEqual({ url: `https://meet.chusoft.ru/${w.room}#config.preferVisitor=true` });
    expect((await attendanceReport(db, w)).attended).toBe(0);
    await accessWebinar(db, config, token, load, new Date("2026-12-02T08:45:00Z"));
    const report = await attendanceReport(db, w);

    expect(report).toMatchObject({ registered: 1, attended: 1, paid: 0, revenueRub: 0 });
    expect(attendanceCsv(report)).toContain("Анна;anna@example.ru;");

    mailer.outbox.length = 0;
    expect(await resendTicketLink(db, config, mailer, w, "anna@example.ru")).toBe(true);
    expect(await accessWebinar(db, config, token, load, NOW)).toEqual({ error: "invalid" });
    expect("url" in (await accessWebinar(db, config, linkToken("anna@example.ru"), load, NOW))).toBe(true);
  });

  it("paid webinar: shop, payment, ticket email and viewer JWT", async () => {
    const w = await webinar(true);

    expect(w.room).toMatch(/^vebinar-p[0-9a-f]{11}$/);
    expect(await registrationState(db, config, w, NOW)).toEqual({ open: false, reason: "shop" });

    const rejecting: ShopGatewayFactory = () => ({
      kind: "yookassa",
      createPayment: async () => { throw new Error("unused"); },
      getPayment: async () => { throw new YooKassaError("unauthorized", 401); },
    });

    expect(await saveTicketShop(db, config, owner.id, { shopId: "123456", secretKey: "live_wrongkey123", sendReceipt: true, vatCode: 1 }, rejecting, NOW))
      .toMatchObject({ ok: false, field: "secretKey" });
    expect(await saveTicketShop(db, config, owner.id, { shopId: "123456", secretKey: "test_goodkey12345", sendReceipt: true, vatCode: 1 }, factory, NOW))
      .toEqual({ ok: true });
    const stored = await db.query<{ sealed: string }>("SELECT secret_key_sealed AS sealed FROM ticket_shops");

    expect(stored[0].sealed).not.toContain("test_goodkey12345");

    const result = await registerForWebinar(db, config, mailer, w, { name: "Олег", email: "oleg@example.ru" }, factory, NOW);

    if (!result.ok || result.kind !== "payment") {
      throw new Error("expected payment");
    }
    expect(result.confirmationUrl).toContain("/dev/pay/");
    expect(gateway.requests[0]).toMatchObject({
      amount: { value: "990.00", currency: "RUB" },
      receipt: { customer: { email: "oleg@example.ru" } },
      confirmation: { return_url: `https://my.chusoft.ru/w/return/${result.ticket.publicId}` },
    });
    expect(mailer.outbox).toHaveLength(0);
    expect(await processTicketPayment(db, config, mailer, result.ticket.publicId, load, factory, NOW)).toBe("pending");

    gateway.complete(result.ticket.paymentId!, true);
    expect(await processTicketPayment(db, config, mailer, result.ticket.publicId, load, factory, NOW)).toBe("active");
    // повторное уведомление не шлёт второе письмо
    expect(await processTicketPayment(db, config, mailer, result.ticket.publicId, load, factory, NOW)).toBe("active");
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0].subject).toBe("Билет: Запуск продукта");

    const access = await accessWebinar(db, config, linkToken("oleg@example.ru"), load, NOW);

    if (!("url" in access)) {
      throw new Error(access.error);
    }
    expect(access.url).toMatch(new RegExp(`^https://meet\\.chusoft\\.ru/${w.room}\\?jwt=.+#config\\.preferVisitor=true$`));
    const claims = decodeJwt(new URL(access.url).searchParams.get("jwt")!) as { room: string; context: Record<string, Record<string, unknown>> };

    expect(claims.room).toBe(w.room);
    expect(claims.context.chusoft_webinar).toEqual({ role: "viewer" });
    expect(claims.context.user.moderator).toBe("false");

    expect(await attendanceReport(db, w)).toMatchObject({ registered: 1, paid: 1, revenueRub: 990 });
  });

  it("canceled payment frees the seat; sold out with a limit", async () => {
    const w = await webinar(true, "1");

    await saveTicketShop(db, config, owner.id, { shopId: "123456", secretKey: "test_goodkey12345", sendReceipt: false, vatCode: 1 }, factory, NOW);
    const first = await registerForWebinar(db, config, mailer, w, { name: "Олег", email: "oleg@example.ru" }, factory, NOW);

    if (!first.ok) {
      throw new Error(first.error);
    }
    expect(gateway.requests[0].receipt).toBeUndefined();
    // неоплаченный билет держит место
    expect(await registerForWebinar(db, config, mailer, w, { name: "Анна", email: "anna@example.ru" }, factory, NOW))
      .toMatchObject({ ok: false, error: "Места закончились." });

    gateway.complete(first.ticket.paymentId!, false);
    expect(await processTicketPayment(db, config, mailer, first.ticket.publicId, load, factory, NOW)).toBe("canceled");
    expect(await registrationState(db, config, w, NOW)).toEqual({ open: true, seatsLeft: 1 });
  });

  it("reminds a day and an hour before, once each", async () => {
    const w = await webinar(false);

    await registerForWebinar(db, config, mailer, w, { name: "Анна", email: "anna@example.ru" }, factory, NOW);
    mailer.outbox.length = 0;

    expect(await sendTicketReminders(db, config, mailer, new Date("2026-12-01T08:00:00Z"))).toBe(0);
    expect(await sendTicketReminders(db, config, mailer, new Date("2026-12-01T09:30:00Z"))).toBe(1);
    expect(mailer.outbox[0].subject).toBe("Вебинар «Запуск продукта» — завтра");
    expect(await sendTicketReminders(db, config, mailer, new Date("2026-12-01T10:00:00Z"))).toBe(0);
    expect(await sendTicketReminders(db, config, mailer, new Date("2026-12-02T08:10:00Z"))).toBe(1);
    expect(mailer.outbox[0].subject).toBe("Вебинар «Запуск продукта» — через час");
    expect(await sendTicketReminders(db, config, mailer, new Date("2026-12-02T08:20:00Z"))).toBe(0);
  });
});
