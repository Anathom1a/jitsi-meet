import { randomBytes } from "node:crypto";

import * as z from "zod";

import { getAccount } from "./billing";
import { roomOwner } from "./branding";
import type { AppConfig } from "./config";
import { notifyCrmAboutRecording } from "./crm";
import type { Db } from "./db";
import type { Mailer } from "./mailer";
import { formatDate, renderMail, sendSafely } from "./notifications";
import { availableFeatures } from "./plans";
import { deleteObject, presignUrl } from "./s3";
import { DAY_MS } from "./subscription";
import { getUserById } from "./users";

/**
 * Записи встреч. Сервер записи (Jibri + chusoft/recorder/finalize.sh в chusoft-meet) кладёт видео
 * и дорожку для расшифровки в S3 и сообщает сюда. Запись получает владелец комнаты, срок хранения —
 * по его тарифу. Функция работает, только если в MEET_SERVER_FEATURES есть recording.
 */

/** Срок хранения записи, если у владельца тариф без записи или владелец не найден. */
export const FALLBACK_RECORDING_DAYS = 7;

export const RecordingUploadSchema = z.object({
  room: z.string().min(1).max(200),
  key: z.string().regex(/^recordings\/[A-Za-z0-9._\-/]+\.mp4$/).max(500),
  audio_key: z.string().regex(/^recordings\/[A-Za-z0-9._\-/]+\.(ogg|opus|mp3|m4a)$/).max(500).optional(),
  size_bytes: z.number().int().nonnegative(),
  duration_sec: z.number().int().nonnegative().optional(),
  started_at: z.number().int().positive().optional(),
});

export type RecordingUpload = z.infer<typeof RecordingUploadSchema>;

export type SummaryStatus = "pending" | "processing" | "done" | "failed";

export interface Recording {
  id: string;
  room: string;
  objectKey: string;
  audioKey: string | null;
  sizeBytes: number;
  durationSec: number | null;
  startedAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
  summaryStatus: SummaryStatus | null;
  summaryError: string | null;
  summary: string | null;
  transcript: string | null;
}

interface RecordingRow {
  public_id: string;
  room: string;
  object_key: string;
  audio_key: string | null;
  size_bytes: string;
  duration_sec: number | null;
  started_at: Date | null;
  created_at: Date;
  expires_at: Date;
  summary_status: SummaryStatus | null;
  summary_error: string | null;
  summary: string | null;
  transcript: string | null;
}

function toRecording(row: RecordingRow): Recording {
  return {
    id: row.public_id,
    room: row.room,
    objectKey: row.object_key,
    audioKey: row.audio_key,
    sizeBytes: Number(row.size_bytes),
    durationSec: row.duration_sec,
    startedAt: row.started_at ? new Date(row.started_at) : null,
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
    summaryStatus: row.summary_status,
    summaryError: row.summary_error,
    summary: row.summary,
    transcript: row.transcript,
  };
}

const COLUMNS = `public_id, room, object_key, audio_key, size_bytes::text AS size_bytes, duration_sec, started_at, created_at,
  expires_at, summary_status, summary_error, summary, transcript`;

export function recordingsEnabled(config: AppConfig): boolean {
  return config.serverFeatures.includes("recording");
}

/** Принимает готовую запись от сервера записи. Повтор с тем же ключом ничего не меняет. */
export async function registerRecording(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  upload: RecordingUpload,
  now = new Date(),
): Promise<{ id: string; owner: string | null; created: boolean }> {
  const room = upload.room.split("/").pop()?.toLowerCase() ?? upload.room;
  const owner = await roomOwner(db, room, now);
  const account = owner ? await getAccount(db, config, owner, now) : null;
  const features = account ? availableFeatures(account.plan, config.serverFeatures) : null;
  const days = account?.plan.recordingDays || FALLBACK_RECORDING_DAYS;
  const summarize = Boolean(features?.summary && upload.audio_key);
  const publicId = randomBytes(9).toString("base64url");
  const inserted = await db.query<{ public_id: string }>(
    `INSERT INTO recordings (public_id, user_id, room, object_key, audio_key, size_bytes, duration_sec, started_at,
       created_at, expires_at, summary_status)
     VALUES ($1, $2::bigint, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (object_key) DO NOTHING
     RETURNING public_id`,
    [
      publicId,
      owner,
      room,
      upload.key,
      upload.audio_key ?? null,
      upload.size_bytes,
      upload.duration_sec ?? null,
      upload.started_at ? new Date(upload.started_at * 1000) : null,
      now,
      new Date(now.getTime() + days * DAY_MS),
      summarize ? "pending" : null,
    ],
  );

  if (!inserted[0]) {
    const existing = await db.query<{ public_id: string }>("SELECT public_id FROM recordings WHERE object_key = $1", [upload.key]);

    return { id: existing[0]?.public_id ?? "", owner, created: false };
  }
  const user = owner ? await getUserById(db, owner) : null;

  if (user) {
    await sendSafely(
      mailer,
      renderMail(
        user,
        `Запись встречи ${room} готова`,
        [
          `Запись встречи «${room}» сохранена в кабинете. Она хранится до ${formatDate(new Date(now.getTime() + days * DAY_MS))}, ` +
            "потом удаляется автоматически.",
          ...(summarize ? ["ИИ-конспект встречи пришлём отдельным письмом, когда он будет готов."] : []),
          "Перед тем как делиться записью, убедитесь, что участники встречи согласны.",
        ],
        { label: "Открыть записи", url: `${config.appUrl}/account/recordings` },
      ),
    );
  }

  // Встреча создана из карточки CRM — ссылка на запись уходит и туда.
  await notifyCrmAboutRecording(db, config, room, { kind: "recording" });

  return { id: publicId, owner, created: true };
}

export async function listRecordings(db: Db, userId: string): Promise<Recording[]> {
  const rows = await db.query<RecordingRow>(
    `SELECT ${COLUMNS} FROM recordings WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [userId],
  );

  return rows.map(toRecording);
}

export async function getRecording(db: Db, userId: string, publicId: string): Promise<Recording | null> {
  const rows = await db.query<RecordingRow>(`SELECT ${COLUMNS} FROM recordings WHERE user_id = $1 AND public_id = $2`, [
    userId,
    publicId,
  ]);

  return rows[0] ? toRecording(rows[0]) : null;
}

/** Ссылка на скачивание записи на 15 минут. */
export function recordingDownloadUrl(config: AppConfig, recording: Recording, now = new Date()): string {
  const date = (recording.startedAt ?? recording.createdAt).toISOString().slice(0, 10);

  return presignUrl(config.s3, "GET", recording.objectKey, { now, downloadName: `${recording.room}-${date}.mp4` });
}

async function deleteFiles(config: AppConfig, keys: Array<string | null>, fetchImpl: typeof fetch): Promise<void> {
  for (const key of keys) {
    if (key) {
      await deleteObject(config.s3, key, fetchImpl);
    }
  }
}

/** Удаляет запись владельца: файлы в хранилище и строку. */
export async function deleteRecording(
  db: Db,
  config: AppConfig,
  userId: string,
  publicId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const recording = await getRecording(db, userId, publicId);

  if (!recording) {
    return false;
  }
  await deleteFiles(config, [recording.objectKey, recording.audioKey], fetchImpl);
  await db.query("DELETE FROM recordings WHERE public_id = $1", [publicId]);

  return true;
}

/** Удаляет записи с истёкшим сроком. Ошибка хранилища оставляет строку до следующего запуска. */
export async function pruneRecordings(
  db: Db,
  config: AppConfig,
  now = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const rows = await db.query<{ public_id: string; object_key: string; audio_key: string | null }>(
    "SELECT public_id, object_key, audio_key FROM recordings WHERE expires_at <= $1 ORDER BY expires_at LIMIT 100",
    [now],
  );
  let deleted = 0;

  for (const row of rows) {
    try {
      await deleteFiles(config, [row.object_key, row.audio_key], fetchImpl);
      await db.query("DELETE FROM recordings WHERE public_id = $1", [row.public_id]);
      deleted++;
    } catch (error) {
      console.error("recording prune failed", row.public_id, error);
    }
  }

  return deleted;
}

/** При удалении аккаунта: конспекты стираются сразу, файлы — при ближайшей очистке. */
export async function expireUserRecordings(db: Db, userId: string, now = new Date()): Promise<void> {
  await db.query(
    "UPDATE recordings SET expires_at = $2, summary = NULL, transcript = NULL, summary_status = NULL WHERE user_id = $1",
    [userId, now],
  );
}

export function formatDuration(sec: number | null): string {
  if (sec === null) {
    return "—";
  }
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);

  return h > 0 ? `${h} ч ${m} мин` : `${Math.max(m, 1)} мин`;
}

export function formatSize(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} ГБ` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} МБ`;
}
