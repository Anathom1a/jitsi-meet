import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount, isUserDeleted } from "./accountDeletion";
import { getAccount, listPayments, processPaymentUpdate, renewDueSubscriptions, startCheckout } from "./billing";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { recordLoginAttempt } from "./loginThrottle";
import { DevMailer } from "./mailer";
import { DAY_MS } from "./subscription";
import {
  createSession,
  createUser,
  getUserById,
  getUserBySession,
  markEmailVerified,
  type User,
  verifyCredentials,
  verifyPassword,
} from "./users";
import { MockGateway } from "./yookassa";

const config = { appUrl: "https://my.chusoft.ru", periodDays: 30, graceDays: 3, yookassaVatCode: 1 } as AppConfig;
const START = new Date("2026-11-25T10:00:00Z");

let db: Db;
let mailer: DevMailer;
let gateway: MockGateway;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  gateway = new MockGateway(config.appUrl);
  user = (await createUser(db, { email: "ivan@example.ru", name: "Иван Петров", password: "secret123" }))!;
  await markEmailVerified(db, user.id);
  user = { ...user, emailVerified: true };
});

afterEach(async () => {
  await db.close();
});

async function subscribe() {
  const { confirmationUrl } = await startCheckout(db, gateway, config, { user, planId: "pro", now: START });
  const id = confirmationUrl.split("/").pop()!;

  gateway.complete(id, true);
  await processPaymentUpdate(db, gateway, config, id, START);
}

describe("account deletion", () => {
  it("erases personal data, ends sessions, stops renewals and keeps anonymous payments", async () => {
    await subscribe();
    const { token } = await createSession(db, user.id);

    await recordLoginAttempt(db, { email: "ivan@example.ru", ip: null, success: false });

    expect(await deleteAccount(db, mailer, config, user, "secret123")).toBe("deleted");

    const row = await getUserById(db, user.id);

    expect(row).toMatchObject({ name: "Удалённый пользователь", emailVerified: false });
    expect(row?.email).toBe(`deleted-${user.id}@deleted.invalid`);
    expect(await isUserDeleted(db, user.id)).toBe(true);
    expect(await getUserBySession(db, token)).toBeNull();
    expect(await verifyCredentials(db, "ivan@example.ru", "secret123")).toBeNull();
    expect(await verifyPassword(db, user.id, "secret123")).toBe(false);

    // подписки и сохранённой карты больше нет — автосписаний не будет
    expect((await getAccount(db, config, user.id)).subscription).toBeNull();
    expect((await renewDueSubscriptions(db, gateway, config, new Date(START.getTime() + 29.5 * DAY_MS))).attempted).toBe(0);

    // платёж остался для бухгалтерии, но без персональных данных
    const payments = await listPayments(db, user.id);

    expect(payments).toHaveLength(1);
    expect(JSON.stringify(payments)).not.toContain("ivan@example.ru");

    const attempts = await db.query("SELECT 1 FROM login_attempts WHERE email = 'ivan@example.ru'");

    expect(attempts).toHaveLength(0);
    expect(mailer.outbox[0]).toMatchObject({ to: "ivan@example.ru", subject: "Аккаунт удалён — Чусофт встреча" });
  });

  it("requires the current password", async () => {
    expect(await deleteAccount(db, mailer, config, user, "wrong")).toBe("wrong-password");
    expect(await isUserDeleted(db, user.id)).toBe(false);
    expect(mailer.outbox).toHaveLength(0);
  });

  it("the same email can register again", async () => {
    await deleteAccount(db, mailer, config, user, "secret123");
    const again = await createUser(db, { email: "ivan@example.ru", name: "Иван", password: "another123" });

    expect(again).not.toBeNull();
    expect(again!.id).not.toBe(user.id);
  });

  it("a payment that completes after deletion does not revive a subscription", async () => {
    const { confirmationUrl } = await startCheckout(db, gateway, config, { user, planId: "pro", now: START });
    const id = confirmationUrl.split("/").pop()!;

    await deleteAccount(db, mailer, config, user, "secret123");
    gateway.complete(id, true);
    expect(await processPaymentUpdate(db, gateway, config, id, START, mailer)).toBe("ignored");
    expect((await getAccount(db, config, user.id)).subscription).toBeNull();
    // письмо «тариф подключён» на стёртый адрес не уходит
    expect(mailer.outbox.filter((m) => m.subject.includes("подключён"))).toHaveLength(0);
  });
});
