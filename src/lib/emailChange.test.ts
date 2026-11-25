import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import {
  CHANGE_MAX_PER_HOUR,
  confirmEmailChange,
  getPendingEmailChange,
  requestEmailChange,
} from "./emailChange";
import { DevMailer } from "./mailer";
import { createUser, getUserById, type User, verifyCredentials, verifyPassword } from "./users";

const config = { appUrl: "https://my.chusoft.ru" } as AppConfig;

let db: Db;
let mailer: DevMailer;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  user = (await createUser(db, { email: "old@example.ru", name: "Пётр", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

const tokenIn = (to: string) =>
  mailer.outbox.find((m) => m.to === to && m.text.includes("token="))!.text.match(/token=([A-Za-z0-9_-]+)/)![1];

describe("email change", () => {
  it("confirms via the new address, notifies the old one, marks the new one verified", async () => {
    expect(await requestEmailChange(db, mailer, config, user, " New@Example.ru ")).toBe("sent");
    expect(mailer.outbox.map((m) => m.to).sort()).toEqual(["new@example.ru", "old@example.ru"]);
    expect(mailer.outbox.find((m) => m.to === "old@example.ru")!.text).not.toContain("token=");
    expect(await getPendingEmailChange(db, user.id)).toBe("new@example.ru");

    const result = await confirmEmailChange(db, mailer, tokenIn("new@example.ru"));

    expect(result).toEqual({ status: "changed", userId: user.id, email: "new@example.ru" });
    const updated = await getUserById(db, user.id);

    expect(updated).toMatchObject({ email: "new@example.ru", emailVerified: true });
    expect(await verifyCredentials(db, "new@example.ru", "secret123")).not.toBeNull();
    expect(await verifyCredentials(db, "old@example.ru", "secret123")).toBeNull();
    expect(mailer.outbox[0]).toMatchObject({ to: "old@example.ru", subject: "Email изменён — Чусофт встреча" });
    expect(await getPendingEmailChange(db, user.id)).toBeNull();
  });

  it("the link works once and expires after 24 hours", async () => {
    const now = new Date("2026-11-25T10:00:00Z");

    await requestEmailChange(db, mailer, config, user, "new@example.ru", now);
    const token = tokenIn("new@example.ru");

    expect(await confirmEmailChange(db, mailer, token, new Date(now.getTime() + 25 * 3600 * 1000))).toEqual({
      status: "invalid",
    });
    expect((await getUserById(db, user.id))?.email).toBe("old@example.ru");
  });

  it("a used link cannot be replayed", async () => {
    await requestEmailChange(db, mailer, config, user, "new@example.ru");
    const token = tokenIn("new@example.ru");

    await confirmEmailChange(db, mailer, token);
    expect(await confirmEmailChange(db, mailer, token)).toEqual({ status: "invalid" });
  });

  it("rejects the same address and addresses of other users", async () => {
    await createUser(db, { email: "busy@example.ru", name: "Занят", password: "secret123" });
    expect(await requestEmailChange(db, mailer, config, user, "OLD@example.ru")).toBe("same");
    expect(await requestEmailChange(db, mailer, config, user, "busy@example.ru")).toBe("taken");
    expect(mailer.outbox).toHaveLength(0);
  });

  it("fails safely if the address was taken before confirmation", async () => {
    await requestEmailChange(db, mailer, config, user, "new@example.ru");
    await createUser(db, { email: "new@example.ru", name: "Успел", password: "secret123" });
    expect(await confirmEmailChange(db, mailer, tokenIn("new@example.ru"))).toEqual({ status: "taken" });
    expect((await getUserById(db, user.id))?.email).toBe("old@example.ru");
  });

  it("a new request replaces the previous one", async () => {
    await requestEmailChange(db, mailer, config, user, "first@example.ru");
    const first = tokenIn("first@example.ru");

    await requestEmailChange(db, mailer, config, user, "second@example.ru");
    expect(await confirmEmailChange(db, mailer, first)).toEqual({ status: "invalid" });
    expect(await getPendingEmailChange(db, user.id)).toBe("second@example.ru");
  });

  it(`allows at most ${CHANGE_MAX_PER_HOUR} requests per hour`, async () => {
    for (let i = 0; i < CHANGE_MAX_PER_HOUR; i++) {
      expect(await requestEmailChange(db, mailer, config, user, `n${i}@example.ru`)).toBe("sent");
    }
    expect(await requestEmailChange(db, mailer, config, user, "late@example.ru")).toBe("rate-limited");
  });

  it("verifies the current password", async () => {
    expect(await verifyPassword(db, user.id, "secret123")).toBe(true);
    expect(await verifyPassword(db, user.id, "wrong")).toBe(false);
  });
});
