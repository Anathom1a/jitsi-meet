import { decodeJwt } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "./accountDeletion";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { createMeetToken, generateRoomName, meetingUrl } from "./meet";
import {
  getRoomAccess,
  getRoomByName,
  getRoomByUser,
  normalizeRoomPassword,
  releaseRoom,
  saveRoom,
  validateRoomName,
} from "./personalRooms";
import { PLANS, type ServerFeature } from "./plans";
import { createUser, type User } from "./users";

const config = {
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  jwtAppId: "chusoft-meet",
  jwtAppSecret: "test-secret-test-secret-test-secret",
  meetTokenTtlSec: 3600,
  appUrl: "https://my.chusoft.ru",
  serverFeatures: [] as ServerFeature[],
} as AppConfig;

let db: Db;
let anna: User;
let boris: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  boris = (await createUser(db, { email: "boris@example.ru", name: "Борис", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("room name rules", () => {
  it("accepts lowercase latin, digits and dashes, 4–32 chars, starting with a letter", () => {
    expect(validateRoomName(" Ivanov ")).toEqual({ name: "ivanov" });
    expect(validateRoomName("team-42")).toEqual({ name: "team-42" });
    expect(validateRoomName("abc")).toEqual({ error: "length" });
    expect(validateRoomName("a".repeat(33))).toEqual({ error: "length" });
    expect(validateRoomName("42team")).toEqual({ error: "format" });
    expect(validateRoomName("team--a")).toEqual({ error: "format" });
    expect(validateRoomName("team-")).toEqual({ error: "format" });
    expect(validateRoomName("иванов")).toEqual({ error: "format" });
  });

  it("rejects service paths and the generated-room pattern", () => {
    expect(validateRoomName("static")).toEqual({ error: "reserved" });
    expect(validateRoomName("http-bind")).toEqual({ error: "reserved" });
    expect(validateRoomName(generateRoomName())).toEqual({ error: "reserved" });
  });

  it("normalizes the password", () => {
    expect(normalizeRoomPassword("  ")).toBeNull();
    expect(normalizeRoomPassword(" 1234 ")).toBe("1234");
    expect(normalizeRoomPassword("x".repeat(40))).toHaveLength(32);
  });
});

describe("personal rooms", () => {
  it("claims, renames and keeps one room per user", async () => {
    expect(await saveRoom(db, anna.id, { name: "anna", lobby: true, password: null })).toMatchObject({
      room: { name: "anna", lobby: true, password: null },
    });
    await saveRoom(db, anna.id, { name: "anna-team", lobby: false, password: "1234" });

    expect(await getRoomByUser(db, anna.id)).toMatchObject({ name: "anna-team", lobby: false, password: "1234" });
    expect(await getRoomByName(db, "anna")).toBeNull();
  });

  it("does not let another user take a claimed name", async () => {
    await saveRoom(db, anna.id, { name: "sales", lobby: true, password: null });
    expect(await saveRoom(db, boris.id, { name: "Sales", lobby: true, password: null })).toEqual({ error: "taken" });
  });

  it("releases the name", async () => {
    await saveRoom(db, anna.id, { name: "sales", lobby: true, password: null });
    await releaseRoom(db, anna.id);
    expect(await saveRoom(db, boris.id, { name: "sales", lobby: true, password: null })).toMatchObject({
      room: { name: "sales" },
    });
  });

  it("owner / guest / free room access", async () => {
    await saveRoom(db, anna.id, { name: "anna", lobby: true, password: null });

    expect((await getRoomAccess(db, "anna", anna.id)).role).toBe("owner");
    expect((await getRoomAccess(db, "anna", boris.id)).role).toBe("guest");
    expect((await getRoomAccess(db, "planerka", boris.id)).role).toBe("free");
  });

  it("account deletion frees the room", async () => {
    await saveRoom(db, anna.id, { name: "anna", lobby: true, password: null });
    await deleteAccount(db, undefined, config, anna, "secret123");
    expect(await getRoomByName(db, "anna")).toBeNull();
  });
});

describe("tokens for personal rooms", () => {
  it("the owner's token carries lobby and password settings", async () => {
    const token = await createMeetToken(config, {
      user: anna,
      plan: PLANS.pro,
      room: "anna",
      personalRoom: { lobby: true, password: "1234" },
    });
    const payload = decodeJwt(token) as { room: string; context: { chusoft_room?: unknown } };

    expect(payload.room).toBe("anna");
    expect(payload.context.chusoft_room).toEqual({ lobby: true, password: "1234" });
  });

  it("no room settings and no password field when not needed", async () => {
    const plain = decodeJwt(await createMeetToken(config, { user: boris, plan: PLANS.free, room: "planerka" })) as {
      context: Record<string, unknown>;
    };
    const noPassword = decodeJwt(
      await createMeetToken(config, {
        user: anna,
        plan: PLANS.pro,
        room: "anna",
        personalRoom: { lobby: false, password: null },
      }),
    ) as { context: { chusoft_room: unknown } };

    expect(plain.context.chusoft_room).toBeUndefined();
    expect(noPassword.context.chusoft_room).toEqual({ lobby: false });
  });

  it("guests get a plain link without a token", () => {
    expect(meetingUrl(config, "anna")).toBe("https://meet.chusoft.ru/anna");
    expect(meetingUrl(config, "anna", "t")).toBe("https://meet.chusoft.ru/anna?jwt=t");
  });
});
