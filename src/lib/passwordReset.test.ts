import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { isResetTokenValid, requestPasswordReset, resetPassword, RESET_MAX_PER_HOUR } from "./passwordReset";
import { createSession, createUser, getUserBySession, type User, verifyCredentials } from "./users";

const config = { appUrl: "https://my.chusoft.ru" } as AppConfig;

let db: Db;
let mailer: DevMailer;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  user = (await createUser(db, { email: "anna@example.ru", name: "Анна <b>", password: "oldpass123" }))!;
});

afterEach(async () => {
  await db.close();
});

function tokenFromMail(index = 0): string {
  const match = mailer.outbox[index].text.match(/token=([A-Za-z0-9_-]+)/);

  return match![1];
}

describe("password reset", () => {
  it("sends a one-time link and sets a new password", async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    await requestPasswordReset(db, mailer, config, "  ANNA@example.ru ", now);
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0].to).toBe("anna@example.ru");
    expect(mailer.outbox[0].text).toContain("https://my.chusoft.ru/reset-password?token=");
    expect(mailer.outbox[0].html).toContain("Анна &lt;b&gt;");

    const token = tokenFromMail();

    expect(await isResetTokenValid(db, token, now)).toBe(true);
    expect(await resetPassword(db, token, "newpass456", now)).toBe(user.id);
    expect(await verifyCredentials(db, "anna@example.ru", "newpass456")).not.toBeNull();
    expect(await verifyCredentials(db, "anna@example.ru", "oldpass123")).toBeNull();

    // второй раз ссылка не работает
    expect(await isResetTokenValid(db, token, now)).toBe(false);
    expect(await resetPassword(db, token, "another789", now)).toBeNull();
  });

  it("does not reveal whether the email exists", async () => {
    await expect(requestPasswordReset(db, mailer, config, "nobody@example.ru")).resolves.toBeUndefined();
    expect(mailer.outbox).toHaveLength(0);
  });

  it("expires after an hour", async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    await requestPasswordReset(db, mailer, config, "anna@example.ru", now);
    const later = new Date(now.getTime() + 61 * 60 * 1000);

    expect(await isResetTokenValid(db, tokenFromMail(), later)).toBe(false);
    expect(await resetPassword(db, tokenFromMail(), "newpass456", later)).toBeNull();
  });

  it("a new request invalidates the previous link", async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    await requestPasswordReset(db, mailer, config, "anna@example.ru", now);
    const first = tokenFromMail();

    await requestPasswordReset(db, mailer, config, "anna@example.ru", new Date(now.getTime() + 60_000));
    const second = tokenFromMail(0);

    expect(await isResetTokenValid(db, first, now)).toBe(false);
    expect(await isResetTokenValid(db, second, now)).toBe(true);
  });

  it(`sends at most ${RESET_MAX_PER_HOUR} emails per hour`, async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    for (let i = 0; i < RESET_MAX_PER_HOUR + 2; i++) {
      await requestPasswordReset(db, mailer, config, "anna@example.ru", new Date(now.getTime() + i * 60_000));
    }
    expect(mailer.outbox).toHaveLength(RESET_MAX_PER_HOUR);

    await requestPasswordReset(db, mailer, config, "anna@example.ru", new Date(now.getTime() + 61 * 60 * 1000));
    expect(mailer.outbox).toHaveLength(RESET_MAX_PER_HOUR + 1);
  });

  it("logs out all existing sessions after the reset", async () => {
    const now = new Date();
    const { token: session } = await createSession(db, user.id, now);

    await requestPasswordReset(db, mailer, config, "anna@example.ru", now);
    await resetPassword(db, tokenFromMail(), "newpass456", now);
    expect(await getUserBySession(db, session, now)).toBeNull();
  });

  it("rejects garbage tokens", async () => {
    expect(await isResetTokenValid(db, "garbage")).toBe(false);
    expect(await resetPassword(db, "garbage", "newpass456")).toBeNull();
  });
});
