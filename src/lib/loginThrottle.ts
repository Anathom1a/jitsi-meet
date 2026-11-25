import type { Db } from "./db";
import { normalizeEmail } from "./users";

/**
 * Ограничение подбора пароля.
 * - На email: не больше EMAIL_MAX_FAILURES неудачных попыток за окно; успешный вход сбрасывает счётчик.
 *   Работает и для незарегистрированных адресов, чтобы ответ не выдавал, есть ли аккаунт.
 * - На IP: не больше IP_MAX_FAILURES неудачных попыток за окно по любым адресам (перебор по базе адресов).
 * Блокировка снимается сама, когда старые попытки выходят из окна.
 */
export const LOGIN_WINDOW_MIN = 15;
export const EMAIL_MAX_FAILURES = 5;
export const IP_MAX_FAILURES = 20;

const WINDOW_MS = LOGIN_WINDOW_MIN * 60 * 1000;

export type LoginCheck = { allowed: true } | { allowed: false; retryAfterSec: number };

export interface LoginAttemptKey {
  email: string;
  /** null, если IP неизвестен (нет доверенного прокси) — тогда действует только лимит по email. */
  ip: string | null;
}

async function blockedUntil(db: Db, sql: string, params: unknown[], max: number, now: Date): Promise<number | null> {
  const rows = await db.query<{ created_at: Date }>(sql, params);

  if (rows.length < max) {
    return null;
  }
  // Блокировка держится, пока max-я по свежести попытка не выйдет из окна.
  const until = rows[max - 1].created_at.getTime() + WINDOW_MS;

  return until > now.getTime() ? until : null;
}

export async function checkLoginAllowed(db: Db, key: LoginAttemptKey, now = new Date()): Promise<LoginCheck> {
  const windowStart = new Date(now.getTime() - WINDOW_MS);
  const email = normalizeEmail(key.email);
  const byEmail = await blockedUntil(
    db,
    `SELECT created_at FROM login_attempts
      WHERE email = $1 AND NOT success AND created_at > $2
        AND created_at > COALESCE(
          (SELECT max(created_at) FROM login_attempts WHERE email = $1 AND success), '-infinity'::timestamptz)
      ORDER BY created_at DESC LIMIT $3`,
    [email, windowStart, EMAIL_MAX_FAILURES],
    EMAIL_MAX_FAILURES,
    now,
  );
  const byIp = key.ip
    ? await blockedUntil(
        db,
        `SELECT created_at FROM login_attempts
          WHERE ip = $1 AND NOT success AND created_at > $2
          ORDER BY created_at DESC LIMIT $3`,
        [key.ip, windowStart, IP_MAX_FAILURES],
        IP_MAX_FAILURES,
        now,
      )
    : null;
  const until = Math.max(byEmail ?? 0, byIp ?? 0);

  if (until === 0) {
    return { allowed: true };
  }

  return { allowed: false, retryAfterSec: Math.ceil((until - now.getTime()) / 1000) };
}

export async function recordLoginAttempt(
  db: Db,
  key: LoginAttemptKey & { success: boolean },
  now = new Date(),
): Promise<void> {
  await db.query("INSERT INTO login_attempts (email, ip, success, created_at) VALUES ($1, $2, $3, $4)", [
    normalizeEmail(key.email),
    key.ip,
    key.success,
    now,
  ]);
}

/** Удаляет записи старше суток (вызывается из cron). */
export async function pruneLoginAttempts(db: Db, now = new Date()): Promise<number> {
  const rows = await db.query("DELETE FROM login_attempts WHERE created_at < $1 RETURNING 1", [
    new Date(now.getTime() - 24 * 60 * 60 * 1000),
  ]);

  return rows.length;
}

export function formatRetryAfter(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const mod10 = minutes % 10;
  const mod100 = minutes % 100;
  const word =
    mod10 === 1 && mod100 !== 11 ? "минуту" : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? "минуты" : "минут";

  return `${minutes} ${word}`;
}
