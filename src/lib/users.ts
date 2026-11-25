import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";

import type { Db } from "./db";
import { DAY_MS } from "./subscription";

export interface User {
  id: string;
  email: string;
  name: string;
}

interface UserRow extends User {
  password_hash: string;
}

export const SESSION_TTL_DAYS = 30;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createUser(db: Db, input: { email: string; name: string; password: string }): Promise<User | null> {
  const hash = await bcrypt.hash(input.password, 10);
  const rows = await db.query<User>(
    `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING
     RETURNING id::text AS id, email, name`,
    [normalizeEmail(input.email), input.name.trim(), hash],
  );

  return rows[0] ?? null;
}

export async function verifyCredentials(db: Db, email: string, password: string): Promise<User | null> {
  const rows = await db.query<UserRow>(
    "SELECT id::text AS id, email, name, password_hash FROM users WHERE email = $1",
    [normalizeEmail(email)],
  );
  const row = rows[0];

  // Сравниваем хеш даже для несуществующего email, чтобы время ответа не выдавало,
  // зарегистрирован ли адрес.
  const ok = await bcrypt.compare(password, row?.password_hash ?? "$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv");

  if (!row || !ok) {
    return null;
  }

  return { id: row.id, email: row.email, name: row.name };
}

export async function getUserById(db: Db, id: string): Promise<User | null> {
  const rows = await db.query<User>("SELECT id::text AS id, email, name FROM users WHERE id = $1", [id]);

  return rows[0] ?? null;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function findUserByEmail(db: Db, email: string): Promise<User | null> {
  const rows = await db.query<User>("SELECT id::text AS id, email, name FROM users WHERE email = $1", [
    normalizeEmail(email),
  ]);

  return rows[0] ?? null;
}

/** Меняет пароль и завершает все сессии пользователя. */
export async function setPassword(db: Db, userId: string, password: string): Promise<void> {
  const hash = await bcrypt.hash(password, 10);

  await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, userId]);
  await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}

/** Создаёт сессию и возвращает токен для cookie. В БД хранится только его хеш. */
export async function createSession(db: Db, userId: string, now = new Date()): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * DAY_MS);

  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
    hashToken(token),
    userId,
    expiresAt,
  ]);

  return { token, expiresAt };
}

export async function getUserBySession(db: Db, token: string, now = new Date()): Promise<User | null> {
  const rows = await db.query<User>(
    `SELECT u.id::text AS id, u.email, u.name
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > $2`,
    [hashToken(token), now],
  );

  return rows[0] ?? null;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}
