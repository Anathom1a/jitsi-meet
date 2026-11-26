import { jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getAccount,
  listPayments,
  processPaymentUpdate,
  renewDueSubscriptions,
  setAutoRenew,
  startCheckout,
} from "./billing";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { createMeetToken, generateRoomName, sanitizeRoomName } from "./meet";
import { availableFeatures, parseServerFeatures, planHighlights, PLANS } from "./plans";
import { DAY_MS, effectivePlanId, nextPeriodEnd } from "./subscription";
import {
  createSession,
  createUser,
  deleteSession,
  getUserBySession,
  markEmailVerified,
  type User,
  verifyCredentials,
} from "./users";
import { MockGateway } from "./yookassa";

const config: AppConfig = {
  appUrl: "http://localhost:3000",
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  jwtAppId: "chusoft-meet",
  jwtAppSecret: "test-secret-test-secret-test-secret",
  meetTokenTtlSec: 3600,
  databaseUrl: "",
  pgliteDir: "memory://",
  yookassaShopId: "",
  yookassaSecretKey: "",
  yookassaVatCode: 1,
  cronSecret: "cron",
  telegramBotToken: "",
  telegramBotUsername: "",
  telegramWebhookSecret: "",
  maxBotToken: "",
  maxBotUsername: "",
  maxWebhookSecret: "",
  vkGroupToken: "",
  vkGroupScreenName: "",
  vkGroupId: 0,
  vkConfirmationCode: "",
  vkCallbackSecret: "",
  meetEventsSecret: "",
  meetLobbyUrl: "",
  serverFeatures: [],
  recordingsSecret: "",
  dataEncryptionKey: "",
  s3: { endpoint: "https://storage.yandexcloud.net", region: "ru-central1", bucket: "", accessKeyId: "", secretAccessKey: "" },
  transcribe: { url: "", apiKey: "", model: "whisper-1" },
  summarize: { url: "", apiKey: "", model: "" },
  smtpHost: "",
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: "",
  smtpPass: "",
  mailFrom: "Чусофт встреча <noreply@chusoft.ru>",
  termsUrl: "https://chusoft.ru/dokumenty/oferta",
  privacyUrl: "https://chusoft.ru/dokumenty/politika",
  consentUrl: "https://chusoft.ru/dokumenty/soglasie",
  periodDays: 30,
  graceDays: 3,
  trustProxy: false,
  isProduction: false,
};

let db: Db;
let gateway: MockGateway;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  gateway = new MockGateway(config.appUrl);
  user = (await createUser(db, { email: "Ivan@Example.ru", name: "Иван", password: "secret123" }))!;
  await markEmailVerified(db, user.id);
  user = { ...user, emailVerified: true };
});

afterEach(async () => {
  await db.close();
});

async function payFor(planId: string, now: Date) {
  const { paymentId, confirmationUrl } = await startCheckout(db, gateway, config, { user, planId, now });
  const providerId = confirmationUrl.split("/").pop()!;

  gateway.complete(providerId, true);

  return { paymentId, providerId, result: await processPaymentUpdate(db, gateway, config, providerId, now) };
}

describe("subscription rules", () => {
  const base = { user_id: "1", plan_id: "pro", auto_renew: true, payment_method_id: "pm" };
  const end = new Date("2026-12-01T00:00:00Z");

  it("uses the paid plan until the period ends, then free", () => {
    const sub = { ...base, status: "active" as const, current_period_end: end };

    expect(effectivePlanId(sub, new Date(end.getTime() - 1), 3)).toBe("pro");
    expect(effectivePlanId(sub, end, 3)).toBe("free");
    expect(effectivePlanId(null, end, 3)).toBe("free");
  });

  it("keeps the plan during the grace period after a failed renewal", () => {
    const sub = { ...base, status: "past_due" as const, current_period_end: end };

    expect(effectivePlanId(sub, new Date(end.getTime() + 2 * DAY_MS), 3)).toBe("pro");
    expect(effectivePlanId(sub, new Date(end.getTime() + 3 * DAY_MS), 3)).toBe("free");
    expect(effectivePlanId({ ...sub, auto_renew: false }, new Date(end.getTime() + DAY_MS), 3)).toBe("free");
  });

  it("extends from the current end when it is in the future", () => {
    const now = new Date("2026-11-25T00:00:00Z");

    expect(nextPeriodEnd(end, now, 30).getTime()).toBe(end.getTime() + 30 * DAY_MS);
    expect(nextPeriodEnd(new Date("2026-01-01T00:00:00Z"), now, 30).getTime()).toBe(now.getTime() + 30 * DAY_MS);
  });
});

describe("users and sessions", () => {
  it("normalizes email, rejects duplicates and wrong passwords", async () => {
    expect(user.email).toBe("ivan@example.ru");
    expect((await createUser(db, { email: "new@example.ru", name: "Новый", password: "secret123" }))?.emailVerified).toBe(
      false,
    );
    expect(await createUser(db, { email: "ivan@example.ru", name: "X", password: "secret123" })).toBeNull();
    expect(await verifyCredentials(db, "IVAN@example.ru", "secret123")).toMatchObject({ id: user.id });
    expect(await verifyCredentials(db, "ivan@example.ru", "wrong")).toBeNull();
    expect(await verifyCredentials(db, "nobody@example.ru", "secret123")).toBeNull();
  });

  it("creates, resolves, expires and deletes sessions", async () => {
    const now = new Date();
    const { token } = await createSession(db, user.id, now);

    expect(await getUserBySession(db, token, now)).toMatchObject({ id: user.id });
    expect(await getUserBySession(db, token, new Date(now.getTime() + 31 * DAY_MS))).toBeNull();
    await deleteSession(db, token);
    expect(await getUserBySession(db, token, now)).toBeNull();
  });
});

describe("checkout and webhook", () => {
  it("activates the plan after a successful payment and saves the card", async () => {
    const now = new Date("2026-11-25T10:00:00Z");
    const { result } = await payFor("pro", now);
    const account = await getAccount(db, config, user.id, now);

    expect(result).toBe("activated");
    expect(account.planId).toBe("pro");
    expect(account.subscription?.payment_method_id).toMatch(/^pm_mock_/);
    expect(account.subscription?.current_period_end.getTime()).toBe(now.getTime() + 30 * DAY_MS);

    const request = gateway.requests[0];

    expect(request.amount).toEqual({ value: "490.00", currency: "RUB" });
    expect(request.save_payment_method).toBe(true);
    expect(request.receipt?.customer.email).toBe("ivan@example.ru");
    expect(request.receipt?.items[0].vat_code).toBe(1);
  });

  it("is idempotent: a repeated notification does not extend the period twice", async () => {
    const now = new Date("2026-11-25T10:00:00Z");
    const { providerId } = await payFor("pro", now);

    expect(await processPaymentUpdate(db, gateway, config, providerId, now)).toBe("ignored");
    const account = await getAccount(db, config, user.id, now);

    expect(account.subscription?.current_period_end.getTime()).toBe(now.getTime() + 30 * DAY_MS);
  });

  it("ignores unknown payments and leaves pending ones pending", async () => {
    expect(await processPaymentUpdate(db, gateway, config, "unknown", new Date())).toBe("ignored");
    const { confirmationUrl } = await startCheckout(db, gateway, config, { user, planId: "pro" });

    expect(await processPaymentUpdate(db, gateway, config, confirmationUrl.split("/").pop()!, new Date())).toBe(
      "pending",
    );
  });

  it("does not activate anything when the user cancels the payment", async () => {
    const { confirmationUrl } = await startCheckout(db, gateway, config, { user, planId: "pro" });
    const providerId = confirmationUrl.split("/").pop()!;

    gateway.complete(providerId, false);
    expect(await processPaymentUpdate(db, gateway, config, providerId, new Date())).toBe("canceled");
    expect((await getAccount(db, config, user.id)).planId).toBe("free");
  });

  it("requires a verified email before payment", async () => {
    await expect(
      startCheckout(db, gateway, config, { user: { ...user, emailVerified: false }, planId: "pro" }),
    ).rejects.toMatchObject({ code: "email-not-verified" });
    expect(gateway.requests).toHaveLength(0);
    expect(await listPayments(db, user.id)).toHaveLength(0);
  });

  it("refuses to sell the free plan or unknown plans", async () => {
    await expect(startCheckout(db, gateway, config, { user, planId: "free" })).rejects.toThrow();
    await expect(startCheckout(db, gateway, config, { user, planId: "gold" })).rejects.toThrow();
  });

  it("switching plan starts a new period on the new plan", async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    await payFor("pro", now);
    const later = new Date(now.getTime() + 10 * DAY_MS);

    await payFor("business", later);
    const account = await getAccount(db, config, user.id, later);

    expect(account.planId).toBe("business");
    expect(account.subscription?.current_period_end.getTime()).toBe(later.getTime() + 30 * DAY_MS);
  });
});

describe("renewals", () => {
  it("charges the saved card a day before the end and extends the period", async () => {
    const start = new Date("2026-11-25T10:00:00Z");

    await payFor("pro", start);
    const end = start.getTime() + 30 * DAY_MS;

    // за двое суток до конца ещё рано
    expect((await renewDueSubscriptions(db, gateway, config, new Date(end - 2 * DAY_MS))).attempted).toBe(0);

    const result = await renewDueSubscriptions(db, gateway, config, new Date(end - 12 * 60 * 60 * 1000));
    const account = await getAccount(db, config, user.id, new Date(end));

    expect(result).toEqual({ attempted: 1, activated: 1, failed: 0 });
    expect(account.planId).toBe("pro");
    expect(account.subscription?.current_period_end.getTime()).toBe(end + 30 * DAY_MS);
    expect(gateway.requests.at(-1)?.payment_method_id).toMatch(/^pm_mock_/);
    expect(gateway.requests.at(-1)?.confirmation).toBeUndefined();
  });

  it("failed renewal → grace period → retry next day → free after grace", async () => {
    const start = new Date("2026-11-25T10:00:00Z");

    await payFor("pro", start);
    const end = start.getTime() + 30 * DAY_MS;

    gateway.failNextRecurring = true;
    expect(await renewDueSubscriptions(db, gateway, config, new Date(end - 60 * 60 * 1000))).toEqual({
      attempted: 1,
      activated: 0,
      failed: 1,
    });

    let account = await getAccount(db, config, user.id, new Date(end + DAY_MS));

    expect(account.subscription?.status).toBe("past_due");
    expect(account.planId).toBe("pro");
    expect(account.inGracePeriod).toBe(true);

    // через час повторно не списываем
    expect((await renewDueSubscriptions(db, gateway, config, new Date(end))).attempted).toBe(0);

    // на следующий день снова отказ, после льготного периода — бесплатный тариф
    gateway.failNextRecurring = true;
    await renewDueSubscriptions(db, gateway, config, new Date(end + DAY_MS));
    account = await getAccount(db, config, user.id, new Date(end + 3 * DAY_MS));
    expect(account.planId).toBe("free");

    // после льготного периода автосписания прекращаются
    expect((await renewDueSubscriptions(db, gateway, config, new Date(end + 4 * DAY_MS))).attempted).toBe(0);
  });

  it("does not renew when auto-renew is turned off but keeps the paid period", async () => {
    const start = new Date("2026-11-25T10:00:00Z");

    await payFor("pro", start);
    await setAutoRenew(db, user.id, false);
    const end = start.getTime() + 30 * DAY_MS;

    expect((await renewDueSubscriptions(db, gateway, config, new Date(end - 60 * 60 * 1000))).attempted).toBe(0);
    expect((await getAccount(db, config, user.id, new Date(end - 1))).planId).toBe("pro");
    expect((await getAccount(db, config, user.id, new Date(end))).planId).toBe("free");
    expect(await listPayments(db, user.id)).toHaveLength(1);
  });
});

describe("meeting token", () => {
  it("contains plan limits and features in the format Jitsi expects", async () => {
    const token = await createMeetToken(config, { user, plan: PLANS.pro, room: "planerka" });
    const { payload, protectedHeader } = await jwtVerify(token, new TextEncoder().encode(config.jwtAppSecret), {
      issuer: "chusoft-meet",
      audience: "chusoft-meet",
    });

    expect(protectedHeader.alg).toBe("HS256");
    expect(payload.sub).toBe("meet.chusoft.ru");
    expect(payload.room).toBe("planerka");
    expect(payload.context).toEqual({
      user: { id: user.id, name: "Иван", email: "ivan@example.ru", moderator: "true" },
      // запись и субтитры входят в «Про», но на сервере пока выключены (MEET_SERVER_FEATURES пуст)
      features: { recording: "false", livestreaming: "false", transcription: "false", hd: "true", "noise-pro": "true", webinar: "false", e2ee: "false", "chat-history": "false" },
      plan: { name: "pro", max_participants: 100, max_duration_min: 0 },
    });
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(3600);
  });

  it("passes server-gated features only when they are enabled on the server", async () => {
    const enabled = { ...config, serverFeatures: parseServerFeatures("recording, transcription,livestreaming,unknown") };
    const token = await createMeetToken(enabled, { user, plan: PLANS.pro, room: "planerka" });
    const { payload } = await jwtVerify(token, new TextEncoder().encode(config.jwtAppSecret));

    expect((payload.context as { features: Record<string, string> }).features).toMatchObject({
      recording: "true",
      transcription: "true",
      // трансляций в «Про» нет, даже если они включены на сервере
      livestreaming: "false",
    });
  });

  it("turns end-to-end encryption on by default only for the Business plan", async () => {
    const e2ee = async (plan: (typeof PLANS)[keyof typeof PLANS]) => {
      const { payload } = await jwtVerify(
        await createMeetToken(config, { user, plan, room: "planerka" }),
        new TextEncoder().encode(config.jwtAppSecret),
      );

      return (payload.context as { features: Record<string, string> }).features.e2ee;
    };

    expect(await e2ee(PLANS.business)).toBe("true");
    expect(await e2ee(PLANS.pro)).toBe("false");
    expect(await e2ee(PLANS.free)).toBe("false");
  });

  it("passes the company virtual background", async () => {
    const url = "https://my.chusoft.ru/api/branding/0123456789abcdef/virtual?v=1";
    const token = await createMeetToken(config, { user, plan: PLANS.business, room: "planerka", companyBackground: url });
    const { payload } = await jwtVerify(token, new TextEncoder().encode(config.jwtAppSecret));

    expect((payload.context as Record<string, unknown>).chusoft_background).toEqual({ url });
  });

  it("hides plan highlights for features that are off on the server", () => {
    expect(planHighlights(PLANS.business, [])).not.toContain("ИИ-конспект встречи");
    expect(planHighlights(PLANS.business, [])).toContain("Брендинг компании");
    expect(planHighlights(PLANS.business, ["recording", "summary"])).toContain("ИИ-конспект встречи");
    // конспект строится по записи: без записи его нет
    expect(availableFeatures(PLANS.business, ["summary"]).summary).toBe(false);
    expect(planHighlights(PLANS.business, ["summary"])).not.toContain("ИИ-конспект встречи");
  });

  it("refuses to sign without a secret", async () => {
    await expect(
      createMeetToken({ ...config, jwtAppSecret: "" }, { user, plan: PLANS.free, room: "abc" }),
    ).rejects.toThrow();
  });

  it("sanitizes and generates room names", () => {
    expect(sanitizeRoomName("  Планёрка Team 42! ")).toBe("team-42");
    expect(sanitizeRoomName("ab")).toBeNull();
    expect(sanitizeRoomName("Мой созвон")).toBeNull();
    expect(sanitizeRoomName(generateRoomName())).not.toBeNull();
  });
});
