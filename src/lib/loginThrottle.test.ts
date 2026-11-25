import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Db, openDb } from "./db";
import {
  checkLoginAllowed,
  EMAIL_MAX_FAILURES,
  formatRetryAfter,
  IP_MAX_FAILURES,
  pruneLoginAttempts,
  recordLoginAttempt,
} from "./loginThrottle";

const T0 = new Date("2026-11-25T10:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60 * 1000);

let db: Db;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
});

afterEach(async () => {
  await db.close();
});

async function fail(email: string, ip: string | null, minute: number) {
  await recordLoginAttempt(db, { email, ip, success: false }, at(minute));
}

describe("login throttle", () => {
  it(`blocks an email after ${EMAIL_MAX_FAILURES} failures and unblocks when they leave the window`, async () => {
    for (let i = 0; i < EMAIL_MAX_FAILURES - 1; i++) {
      await fail("user@example.ru", "1.1.1.1", i);
    }
    expect(await checkLoginAllowed(db, { email: "user@example.ru", ip: "1.1.1.1" }, at(4))).toEqual({ allowed: true });

    await fail("USER@example.ru", "1.1.1.1", 4);
    const blocked = await checkLoginAllowed(db, { email: " user@EXAMPLE.ru", ip: "2.2.2.2" }, at(5));

    // первая из пяти неудач (минута 0) выйдет из 15-минутного окна на 15-й минуте
    expect(blocked).toEqual({ allowed: false, retryAfterSec: 10 * 60 });

    expect((await checkLoginAllowed(db, { email: "user@example.ru", ip: null }, at(15.01))).allowed).toBe(true);
  });

  it("a successful login resets the email counter", async () => {
    for (let i = 0; i < EMAIL_MAX_FAILURES - 1; i++) {
      await fail("user@example.ru", null, i);
    }
    await recordLoginAttempt(db, { email: "user@example.ru", ip: null, success: true }, at(4));
    await fail("user@example.ru", null, 5);
    expect((await checkLoginAllowed(db, { email: "user@example.ru", ip: null }, at(6))).allowed).toBe(true);
  });

  it("limits an IP trying many different emails", async () => {
    for (let i = 0; i < IP_MAX_FAILURES; i++) {
      await fail(`victim${i}@example.ru`, "6.6.6.6", i * 0.5);
    }
    const fromAttacker = await checkLoginAllowed(db, { email: "fresh@example.ru", ip: "6.6.6.6" }, at(10));

    expect(fromAttacker.allowed).toBe(false);
    // тот же email с другого IP не заблокирован — у него одна неудача
    expect((await checkLoginAllowed(db, { email: "victim0@example.ru", ip: "7.7.7.7" }, at(10))).allowed).toBe(true);
    // без IP лимит по IP не применяется
    expect((await checkLoginAllowed(db, { email: "fresh@example.ru", ip: null }, at(10))).allowed).toBe(true);
  });

  it("applies to unknown emails the same way (no account enumeration)", async () => {
    for (let i = 0; i < EMAIL_MAX_FAILURES; i++) {
      await fail("nobody@example.ru", null, i);
    }
    expect((await checkLoginAllowed(db, { email: "nobody@example.ru", ip: null }, at(5))).allowed).toBe(false);
  });

  it("prunes attempts older than a day", async () => {
    await fail("user@example.ru", null, 0);
    await fail("user@example.ru", null, 23 * 60);
    expect(await pruneLoginAttempts(db, at(24 * 60 + 1))).toBe(1);
  });

  it("formats the wait time in Russian", () => {
    expect(formatRetryAfter(30)).toBe("1 минуту");
    expect(formatRetryAfter(120)).toBe("2 минуты");
    expect(formatRetryAfter(600)).toBe("10 минут");
    expect(formatRetryAfter(11 * 60)).toBe("11 минут");
    expect(formatRetryAfter(21 * 60)).toBe("21 минуту");
  });
});
