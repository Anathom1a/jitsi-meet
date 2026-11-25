import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { Db } from "./db";

/**
 * Ключи API для встраивания Чусофт встречи на сайт клиента.
 * Формат: chm_<prefix>_<secret>. Prefix (8 hex) виден в кабинете и служит для поиска,
 * в базе хранится только SHA-256 секрета. Ключ показывается один раз — при создании.
 * Ключ предназначен для сервера клиента: в браузер его передавать нельзя.
 */
export const API_KEY_MAX_ACTIVE = 5;
/** Запросов в минуту на ключ. */
export const API_RATE_LIMIT_PER_MIN = 60;

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

const KEY_RE = /^chm_([0-9a-f]{8})_([A-Za-z0-9_-]{43})$/;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export type CreateApiKeyResult = { key: string; apiKey: ApiKey } | { error: "limit" | "name" };

export async function createApiKey(db: Db, userId: string, nameInput: string): Promise<CreateApiKeyResult> {
  const name = nameInput.trim().slice(0, 60);

  if (!name) {
    return { error: "name" };
  }
  const active = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL",
    [userId],
  );

  if (Number(active[0]?.count ?? 0) >= API_KEY_MAX_ACTIVE) {
    return { error: "limit" };
  }
  const prefix = randomBytes(4).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const rows = await db.query<ApiKey>(
    `INSERT INTO api_keys (user_id, name, prefix, secret_hash) VALUES ($1, $2, $3, $4)
     RETURNING id::text AS id, name, prefix, created_at AS "createdAt", last_used_at AS "lastUsedAt"`,
    [userId, name, prefix, sha256(secret)],
  );

  return { key: `chm_${prefix}_${secret}`, apiKey: rows[0] };
}

export async function listApiKeys(db: Db, userId: string): Promise<ApiKey[]> {
  return db.query<ApiKey>(
    `SELECT id::text AS id, name, prefix, created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
    [userId],
  );
}

export async function revokeApiKey(db: Db, userId: string, keyId: string): Promise<boolean> {
  if (!/^\d+$/.test(keyId)) {
    return false;
  }
  const rows = await db.query(
    "UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING 1",
    [keyId, userId],
  );

  return rows.length > 0;
}

/** Проверяет ключ из заголовка Authorization. Возвращает владельца или null. */
export async function verifyApiKey(
  db: Db,
  raw: string,
  now = new Date(),
): Promise<{ keyId: string; userId: string } | null> {
  const match = KEY_RE.exec(raw.trim());

  if (!match) {
    return null;
  }
  const rows = await db.query<{ id: string; user_id: string; secret_hash: string }>(
    `SELECT k.id::text AS id, k.user_id::text AS user_id, k.secret_hash
       FROM api_keys k JOIN users u ON u.id = k.user_id
      WHERE k.prefix = $1 AND k.revoked_at IS NULL AND u.deleted_at IS NULL`,
    [match[1]],
  );
  const row = rows[0];

  if (!row) {
    return null;
  }
  const expected = Buffer.from(row.secret_hash, "hex");
  const actual = Buffer.from(sha256(match[2]), "hex");

  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }
  await db.query("UPDATE api_keys SET last_used_at = $2 WHERE id = $1", [row.id, now]);

  return { keyId: row.id, userId: row.user_id };
}

/**
 * Учитывает запрос и проверяет лимит частоты. Возвращает false, если лимит превышен.
 */
export async function consumeApiRequest(db: Db, keyId: string, now = new Date()): Promise<boolean> {
  const recent = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM api_requests WHERE key_id = $1 AND created_at > $2",
    [keyId, new Date(now.getTime() - 60_000)],
  );

  if (Number(recent[0]?.count ?? 0) >= API_RATE_LIMIT_PER_MIN) {
    return false;
  }
  await db.query("INSERT INTO api_requests (key_id, created_at) VALUES ($1, $2)", [keyId, now]);

  return true;
}

export async function pruneApiRequests(db: Db, now = new Date()): Promise<number> {
  const rows = await db.query("DELETE FROM api_requests WHERE created_at < $1 RETURNING 1", [
    new Date(now.getTime() - 24 * 60 * 60 * 1000),
  ]);

  return rows.length;
}
