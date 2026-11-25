import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { processPaymentUpdate, renewDueSubscriptions, setAutoRenew, startCheckout } from "./billing";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer, type Mailer } from "./mailer";
import { notifyEndedSubscriptions, sendRenewalReminders } from "./notifications";
import { DAY_MS } from "./subscription";
import { createUser, markEmailVerified, type User } from "./users";
import { MockGateway } from "./yookassa";

const config = {
  appUrl: "https://my.chusoft.ru",
  periodDays: 30,
  graceDays: 3,
  yookassaVatCode: 1,
} as AppConfig;

const START = new Date("2026-11-25T10:00:00Z");
const END = START.getTime() + 30 * DAY_MS;

let db: Db;
let gateway: MockGateway;
let mailer: DevMailer;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  gateway = new MockGateway(config.appUrl);
  mailer = new DevMailer();
  user = (await createUser(db, { email: "maria@example.ru", name: "Мария", password: "secret123" }))!;
  await markEmailVerified(db, user.id);
  user = { ...user, emailVerified: true };
});

afterEach(async () => {
  await db.close();
});

async function subscribe(m: Mailer | undefined = mailer) {
  const { confirmationUrl } = await startCheckout(db, gateway, config, { user, planId: "pro", now: START });
  const id = confirmationUrl.split("/").pop()!;

  gateway.complete(id, true);

  return { id, result: await processPaymentUpdate(db, gateway, config, id, START, m) };
}

const subjects = () => mailer.outbox.map((m) => m.subject);

describe("payment emails", () => {
  it("confirms the first payment once, with amount and next charge date", async () => {
    const { id } = await subscribe();

    expect(subjects()).toEqual(["Тариф «Про» подключён"]);
    expect(mailer.outbox[0].to).toBe("maria@example.ru");
    expect(mailer.outbox[0].text).toContain("490 ₽");
    expect(mailer.outbox[0].text).toContain("25 декабря 2026");
    expect(mailer.outbox[0].text).toContain("https://my.chusoft.ru/account");

    await processPaymentUpdate(db, gateway, config, id, START, mailer);
    expect(mailer.outbox).toHaveLength(1);
  });

  it("confirms a successful renewal", async () => {
    await subscribe();
    await renewDueSubscriptions(db, gateway, config, new Date(END - 12 * 60 * 60 * 1000), mailer);
    expect(subjects()[0]).toBe("Подписка продлена — тариф «Про»");
    expect(mailer.outbox[0].text).toContain("24 января 2027");
  });

  it("warns about the first failed renewal only", async () => {
    await subscribe();
    gateway.failNextRecurring = true;
    await renewDueSubscriptions(db, gateway, config, new Date(END - 60 * 60 * 1000), mailer);
    expect(subjects()[0]).toBe("Не удалось продлить тариф «Про»");
    // льготный период: 3 дня после 25 декабря
    expect(mailer.outbox[0].text).toContain("28 декабря 2026");

    gateway.failNextRecurring = true;
    await renewDueSubscriptions(db, gateway, config, new Date(END + DAY_MS), mailer);
    expect(subjects().filter((s) => s.startsWith("Не удалось"))).toHaveLength(1);
  });

  it("a broken mailer does not break the payment", async () => {
    const broken: Mailer = {
      kind: "smtp",
      send: async (): Promise<void> => {
        throw new Error("SMTP down");
      },
    };

    expect((await subscribe(broken)).result).toBe("activated");
  });
});

describe("renewal reminders", () => {
  it(`reminds once, ${3} days before the charge`, async () => {
    await subscribe();
    mailer.outbox.length = 0;

    expect(await sendRenewalReminders(db, mailer, config, new Date(END - 5 * DAY_MS))).toBe(0);
    expect(await sendRenewalReminders(db, mailer, config, new Date(END - 2.5 * DAY_MS))).toBe(1);
    expect(subjects()).toEqual(["Скоро продление тарифа «Про»"]);
    // списание — за сутки до конца периода
    expect(mailer.outbox[0].text).toContain("24 декабря 2026");
    expect(await sendRenewalReminders(db, mailer, config, new Date(END - 2 * DAY_MS))).toBe(0);
  });

  it("does not remind when auto-renew is off", async () => {
    await subscribe();
    await setAutoRenew(db, user.id, false);
    expect(await sendRenewalReminders(db, mailer, config, new Date(END - 2.5 * DAY_MS))).toBe(0);
  });

  it("reminds again for the next period after renewal", async () => {
    await subscribe();
    await sendRenewalReminders(db, mailer, config, new Date(END - 2.5 * DAY_MS));
    await renewDueSubscriptions(db, gateway, config, new Date(END - 12 * 60 * 60 * 1000), mailer);
    const nextEnd = END + 30 * DAY_MS;

    expect(await sendRenewalReminders(db, mailer, config, new Date(nextEnd - 2.5 * DAY_MS))).toBe(1);
  });
});

describe("plan ended", () => {
  it("notifies once when the period ends with auto-renew off", async () => {
    await subscribe();
    await setAutoRenew(db, user.id, false);
    mailer.outbox.length = 0;

    expect(await notifyEndedSubscriptions(db, mailer, config, new Date(END - 1000))).toBe(0);
    expect(await notifyEndedSubscriptions(db, mailer, config, new Date(END + 1000))).toBe(1);
    expect(subjects()).toEqual(["Тариф «Про» отключён"]);
    expect(await notifyEndedSubscriptions(db, mailer, config, new Date(END + DAY_MS))).toBe(0);
  });

  it("notifies after the grace period when renewals keep failing", async () => {
    await subscribe();
    gateway.failNextRecurring = true;
    await renewDueSubscriptions(db, gateway, config, new Date(END - 60 * 60 * 1000), mailer);

    expect(await notifyEndedSubscriptions(db, mailer, config, new Date(END + 2 * DAY_MS))).toBe(0);
    expect(await notifyEndedSubscriptions(db, mailer, config, new Date(END + 3 * DAY_MS + 1000))).toBe(1);
  });

  it("stays silent for an active subscription that will renew", async () => {
    await subscribe();
    expect(await notifyEndedSubscriptions(db, mailer, config, new Date(END + 1000))).toBe(0);
  });
});
