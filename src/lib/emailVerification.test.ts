import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { sendVerificationEmail, VERIFY_MAX_PER_HOUR, verifyEmail } from "./emailVerification";
import { DevMailer } from "./mailer";
import { requestPasswordReset, resetPassword } from "./passwordReset";
import { createUser, getUserById, type User } from "./users";

const config = { appUrl: "https://my.chusoft.ru" } as AppConfig;

let db: Db;
let mailer: DevMailer;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  user = (await createUser(db, { email: "oleg@example.ru", name: "Олег", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

function tokenFromMail(index = 0): string {
  return mailer.outbox[index].text.match(/token=([A-Za-z0-9_-]+)/)![1];
}

describe("email verification", () => {
  it("new users are unverified until they open the link", async () => {
    expect(user.emailVerified).toBe(false);
    expect(await sendVerificationEmail(db, mailer, config, user)).toBe("sent");
    expect(mailer.outbox[0].to).toBe("oleg@example.ru");
    expect(mailer.outbox[0].text).toContain("https://my.chusoft.ru/verify-email?token=");

    expect(await verifyEmail(db, tokenFromMail())).toBe("verified");
    expect((await getUserById(db, user.id))?.emailVerified).toBe(true);
  });

  it("a second click says already verified (e.g. after a mail scanner)", async () => {
    await sendVerificationEmail(db, mailer, config, user);
    await verifyEmail(db, tokenFromMail());
    expect(await verifyEmail(db, tokenFromMail())).toBe("already-verified");
  });

  it("expired and unknown links are invalid", async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    await sendVerificationEmail(db, mailer, config, user, now);
    expect(await verifyEmail(db, tokenFromMail(), new Date(now.getTime() + 25 * 60 * 60 * 1000))).toBe("invalid");
    expect(await verifyEmail(db, "garbage")).toBe("invalid");
    expect((await getUserById(db, user.id))?.emailVerified).toBe(false);
  });

  it("resending invalidates the previous link", async () => {
    await sendVerificationEmail(db, mailer, config, user);
    const first = tokenFromMail();

    await sendVerificationEmail(db, mailer, config, user);
    expect(await verifyEmail(db, first)).toBe("invalid");
    expect(await verifyEmail(db, tokenFromMail(0))).toBe("verified");
  });

  it(`sends at most ${VERIFY_MAX_PER_HOUR} emails per hour and nothing once verified`, async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    for (let i = 0; i < VERIFY_MAX_PER_HOUR; i++) {
      expect(await sendVerificationEmail(db, mailer, config, user, new Date(now.getTime() + i * 1000))).toBe("sent");
    }
    expect(await sendVerificationEmail(db, mailer, config, user, now)).toBe("rate-limited");
    expect(await sendVerificationEmail(db, mailer, config, { ...user, emailVerified: true })).toBe("already-verified");
    expect(mailer.outbox).toHaveLength(VERIFY_MAX_PER_HOUR);
  });

  it("resetting the password by email link also verifies the email", async () => {
    await requestPasswordReset(db, mailer, config, "oleg@example.ru");
    await resetPassword(db, tokenFromMail(), "newpass456");
    expect((await getUserById(db, user.id))?.emailVerified).toBe(true);
  });
});
