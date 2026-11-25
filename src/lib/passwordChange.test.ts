import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer, type Mailer } from "./mailer";
import { changePassword } from "./passwordChange";
import { createSession, createUser, getUserBySession, type User, verifyCredentials } from "./users";

const config = { appUrl: "https://my.chusoft.ru" } as AppConfig;

let db: Db;
let mailer: DevMailer;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  user = (await createUser(db, { email: "olga@example.ru", name: "Ольга", password: "oldpass123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("password change", () => {
  it("changes the password, ends all sessions and sends a notice", async () => {
    const { token } = await createSession(db, user.id);

    expect(await changePassword(db, mailer, config, user, { current: "oldpass123", next: "newpass456" })).toBe("changed");
    expect(await verifyCredentials(db, "olga@example.ru", "newpass456")).not.toBeNull();
    expect(await verifyCredentials(db, "olga@example.ru", "oldpass123")).toBeNull();
    expect(await getUserBySession(db, token)).toBeNull();
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0]).toMatchObject({ to: "olga@example.ru", subject: "Пароль изменён — Чусофт встреча" });
    expect(mailer.outbox[0].text).toContain("https://my.chusoft.ru/forgot-password");
  });

  it("requires the current password", async () => {
    expect(await changePassword(db, mailer, config, user, { current: "wrong", next: "newpass456" })).toBe(
      "wrong-password",
    );
    expect(await verifyCredentials(db, "olga@example.ru", "oldpass123")).not.toBeNull();
    expect(mailer.outbox).toHaveLength(0);
  });

  it("rejects the same password", async () => {
    expect(await changePassword(db, mailer, config, user, { current: "oldpass123", next: "oldpass123" })).toBe("same");
  });

  it("a broken mailer does not block the change", async () => {
    const broken: Mailer = {
      kind: "smtp",
      send: async (): Promise<void> => {
        throw new Error("SMTP down");
      },
    };

    expect(await changePassword(db, broken, config, user, { current: "oldpass123", next: "newpass456" })).toBe("changed");
  });
});
