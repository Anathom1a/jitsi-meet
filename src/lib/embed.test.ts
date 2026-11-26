import { decodeJwt } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "./accountDeletion";
import {
  API_KEY_MAX_ACTIVE,
  API_RATE_LIMIT_PER_MIN,
  consumeApiRequest,
  createApiKey,
  listApiKeys,
  pruneApiRequests,
  revokeApiKey,
  verifyApiKey,
} from "./apiKeys";
import type { AppConfig } from "./config";
import type { ServerFeature } from "./plans";
import { type Db, openDb } from "./db";
import { createEmbedMeeting } from "./embed";
import { validateRoomName } from "./personalRooms";
import { DAY_MS } from "./subscription";
import { createUser, type User } from "./users";

const config = {
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  jwtAppId: "chusoft-meet",
  jwtAppSecret: "test-secret-test-secret-test-secret",
  meetTokenTtlSec: 86400,
  appUrl: "https://my.chusoft.ru",
  graceDays: 3,
  periodDays: 30,
  serverFeatures: [] as ServerFeature[],
} as AppConfig;

const NOW = new Date("2026-11-25T10:00:00Z");

let db: Db;
let owner: User;

async function subscribe(userId: string, planId: string) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew)
     VALUES ($1, $2, 'active', $3, true)`,
    [userId, planId, new Date(NOW.getTime() + 30 * DAY_MS)],
  );
}

async function newKey(userId = owner.id) {
  const result = await createApiKey(db, userId, "Сайт школы");

  if ("error" in result) {
    throw new Error(result.error);
  }

  return result;
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  owner = (await createUser(db, { email: "school@example.ru", name: "Школа", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("API keys", () => {
  it("creates a key that is shown once and verifies by hash", async () => {
    const { key, apiKey } = await newKey();

    expect(key).toMatch(/^chm_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
    expect(key.startsWith(`chm_${apiKey.prefix}_`)).toBe(true);

    const stored = await db.query<{ secret_hash: string }>("SELECT secret_hash FROM api_keys");

    // Секрет (base64url) сам может содержать «_», поэтому берём всё после префикса.
    const secret = key.slice(`chm_${apiKey.prefix}_`.length);

    expect(stored[0].secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0].secret_hash).not.toContain(secret);
    expect(await verifyApiKey(db, key, NOW)).toEqual({ keyId: apiKey.id, userId: owner.id });
    expect((await listApiKeys(db, owner.id))[0].lastUsedAt?.getTime()).toBe(NOW.getTime());
  });

  it("rejects wrong secrets, garbage and revoked keys", async () => {
    const { key, apiKey } = await newKey();
    const wrong = key.slice(0, -1) + (key.endsWith("A") ? "B" : "A");

    expect(await verifyApiKey(db, wrong)).toBeNull();
    expect(await verifyApiKey(db, "chm_nothing")).toBeNull();
    expect(await revokeApiKey(db, owner.id, apiKey.id)).toBe(true);
    expect(await verifyApiKey(db, key)).toBeNull();
    expect(await listApiKeys(db, owner.id)).toHaveLength(0);
  });

  it("cannot revoke someone else's key", async () => {
    const other = (await createUser(db, { email: "other@example.ru", name: "Другой", password: "secret123" }))!;
    const { key, apiKey } = await newKey();

    expect(await revokeApiKey(db, other.id, apiKey.id)).toBe(false);
    expect(await verifyApiKey(db, key)).not.toBeNull();
  });

  it(`allows at most ${API_KEY_MAX_ACTIVE} active keys`, async () => {
    for (let i = 0; i < API_KEY_MAX_ACTIVE; i++) {
      await newKey();
    }
    expect(await createApiKey(db, owner.id, "лишний")).toEqual({ error: "limit" });
    expect(await createApiKey(db, owner.id, "  ")).toEqual({ error: "name" });
  });

  it("keys stop working when the account is deleted", async () => {
    const { key } = await newKey();

    await deleteAccount(db, undefined, config, owner, "secret123");
    expect(await verifyApiKey(db, key)).toBeNull();
  });

  it(`limits to ${API_RATE_LIMIT_PER_MIN} requests per minute and prunes old ones`, async () => {
    const { apiKey } = await newKey();

    for (let i = 0; i < API_RATE_LIMIT_PER_MIN; i++) {
      expect(await consumeApiRequest(db, apiKey.id, new Date(NOW.getTime() + i * 100))).toBe(true);
    }
    expect(await consumeApiRequest(db, apiKey.id, new Date(NOW.getTime() + 10_000))).toBe(false);
    expect(await consumeApiRequest(db, apiKey.id, new Date(NOW.getTime() + 70_000))).toBe(true);
    expect(await pruneApiRequests(db, new Date(NOW.getTime() + 2 * DAY_MS))).toBe(API_RATE_LIMIT_PER_MIN + 1);
  });
});

describe("embed meetings", () => {
  it("issues a token in the account's namespace with the owner's plan", async () => {
    await subscribe(owner.id, "business");
    const { apiKey } = await newKey();
    const result = await createEmbedMeeting(
      db,
      config,
      { keyId: apiKey.id, userId: owner.id },
      { room: "Lesson 42", name: "Ученик", ttlMinutes: 30 },
      NOW,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const { meeting } = result;

    expect(meeting.room).toBe(`c${owner.id}-lesson-42`);
    expect(meeting.domain).toBe("meet.chusoft.ru");
    expect(meeting.url).toBe(`https://meet.chusoft.ru/c${owner.id}-lesson-42?jwt=${meeting.jwt}`);
    expect(meeting.expiresAt).toBe(new Date(NOW.getTime() + 30 * 60_000).toISOString());

    const claims = decodeJwt(meeting.jwt) as {
      room: string;
      exp: number;
      iat: number;
      context: { user: Record<string, string>; plan: { name: string } };
    };

    expect(claims.room).toBe(meeting.room);
    expect(claims.exp - claims.iat).toBe(30 * 60);
    expect(claims.context.user).toMatchObject({ name: "Ученик", moderator: "false" });
    expect(claims.context.user.id).toMatch(new RegExp(`^embed-${apiKey.id}-`));
    expect(claims.context.user.email).toBeUndefined();
    expect(claims.context.plan.name).toBe("business");
  });

  it("moderator tokens and random room names", async () => {
    await subscribe(owner.id, "business");
    const { apiKey } = await newKey();
    const result = await createEmbedMeeting(
      db,
      config,
      { keyId: apiKey.id, userId: owner.id },
      { name: "Учитель", email: "t@example.ru", moderator: true },
      NOW,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.meeting.room).toMatch(new RegExp(`^c${owner.id}-[0-9a-f]{12}$`));
      expect((decodeJwt(result.meeting.jwt) as { context: { user: Record<string, string> } }).context.user)
        .toMatchObject({ moderator: "true", email: "t@example.ru" });
    }
  });

  it("requires the Business plan", async () => {
    const { apiKey } = await newKey();

    expect(await createEmbedMeeting(db, config, { keyId: apiKey.id, userId: owner.id }, { name: "X" }, NOW))
      .toMatchObject({ ok: false, status: 403, error: "plan_required" });

    await subscribe(owner.id, "pro");
    expect(await createEmbedMeeting(db, config, { keyId: apiKey.id, userId: owner.id }, { name: "X" }, NOW))
      .toMatchObject({ ok: false, status: 403 });
  });

  it("validates the request", async () => {
    await subscribe(owner.id, "business");
    const { apiKey } = await newKey();
    const call = (body: unknown) => createEmbedMeeting(db, config, { keyId: apiKey.id, userId: owner.id }, body, NOW);

    expect(await call({})).toMatchObject({ ok: false, status: 422, error: "invalid_request" });
    expect(await call({ name: "X", ttlMinutes: 99999 })).toMatchObject({ ok: false, status: 422 });
    expect(await call({ name: "X", room: "!!!" })).toMatchObject({ ok: false, status: 422, error: "invalid_room" });
  });

  it("refuses a room that is somebody's personal room", async () => {
    await subscribe(owner.id, "business");
    const { apiKey } = await newKey();

    await db.query("INSERT INTO personal_rooms (user_id, name) VALUES ($1, $2)", [owner.id, `c${owner.id}-sales`]);
    expect(
      await createEmbedMeeting(db, config, { keyId: apiKey.id, userId: owner.id }, { name: "X", room: "sales" }, NOW),
    ).toMatchObject({ ok: false, status: 409, error: "room_taken" });
  });

  it("personal rooms cannot use the embed prefix", () => {
    expect(validateRoomName("c12-sales")).toEqual({ error: "reserved" });
    expect(validateRoomName("csales")).toEqual({ name: "csales" });
  });
});
