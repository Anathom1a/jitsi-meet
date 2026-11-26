import type { AppConfig } from "./config";
import { notifyCrmAboutRecording } from "./crm";
import type { Db } from "./db";
import type { Mailer } from "./mailer";
import { renderMail, sendSafely } from "./notifications";
import { presignUrl } from "./s3";
import { getUserById } from "./users";

/**
 * ИИ-конспект встречи по записи. Сервер записи кладёт рядом с видео сжатую звуковую дорожку
 * (моно, 16 кГц, Opus): её распознаёт OpenAI-совместимый сервис (faster-whisper, speaches и т. п.
 * на своём сервере с GPU), а конспект пишет OpenAI-совместимая языковая модель (например, YandexGPT).
 * Внешний сервис выбирайте с серверами в РФ: расшифровка — персональные данные участников.
 * Работает, только если в MEET_SERVER_FEATURES есть summary и recording.
 */

/** Сколько раз пробовать построить конспект. */
export const SUMMARY_MAX_ATTEMPTS = 3;
/** Ограничение OpenAI-совместимых API на файл для распознавания. */
export const TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024;
/** Сколько символов расшифровки отдавать модели (≈ 2 часа речи). */
export const TRANSCRIPT_MAX_CHARS = 120_000;

export const SUMMARY_PROMPT =
  "Ты помощник, который пишет конспекты рабочих встреч на русском языке. По расшифровке встречи составь конспект " +
  "в формате Markdown из разделов: «Кратко» (3–5 предложений), «Обсудили» (список тем), «Решения», " +
  "«Задачи» (кто, что и к какому сроку, если это прозвучало). Не придумывай того, чего нет в расшифровке; " +
  "если раздел пуст, напиши «—». Расшифровка распознана автоматически и может содержать ошибки.";

export function summaryConfigured(config: AppConfig): boolean {
  return Boolean(config.transcribe.url && config.summarize.url && config.summarize.model);
}

class SummaryError extends Error {
  constructor(
    message: string,
    /** false — повторять бесполезно (например, запись слишком длинная) */
    readonly retryable = true,
  ) {
    super(message);
  }
}

function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

export async function transcribe(config: AppConfig, audioUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const audio = await fetchImpl(audioUrl, { signal: AbortSignal.timeout(120_000) });

  if (!audio.ok) {
    throw new SummaryError(`audio download: HTTP ${audio.status}`);
  }
  const blob = await audio.blob();

  if (blob.size > TRANSCRIBE_MAX_BYTES) {
    throw new SummaryError("Запись слишком длинная для конспекта", false);
  }
  const form = new FormData();

  form.append("file", blob, "audio.ogg");
  form.append("model", config.transcribe.model);
  form.append("language", "ru");
  form.append("response_format", "text");
  const response = await fetchImpl(`${config.transcribe.url}/audio/transcriptions`, {
    method: "POST",
    headers: authHeaders(config.transcribe.apiKey),
    body: form,
    signal: AbortSignal.timeout(30 * 60_000),
  });

  if (!response.ok) {
    throw new SummaryError(`transcription: HTTP ${response.status}`);
  }
  const text = await response.text();

  // response_format=text поддерживают не все сервисы: тогда приходит JSON { text }.
  try {
    const json = JSON.parse(text) as { text?: unknown };

    if (typeof json?.text === "string") {
      return json.text.trim();
    }
  } catch {
    // обычный текст
  }

  return text.trim();
}

export async function summarize(config: AppConfig, transcript: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(`${config.summarize.url}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(config.summarize.apiKey) },
    body: JSON.stringify({
      model: config.summarize.model,
      temperature: 0.2,
      messages: [
        { role: "system", content: SUMMARY_PROMPT },
        { role: "user", content: transcript.slice(0, TRANSCRIPT_MAX_CHARS) },
      ],
    }),
    signal: AbortSignal.timeout(5 * 60_000),
  });

  if (!response.ok) {
    throw new SummaryError(`summary: HTTP ${response.status}`);
  }
  const json = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = json.choices?.[0]?.message?.content;

  if (typeof content !== "string" || !content.trim()) {
    throw new SummaryError("summary: empty response");
  }

  return content.trim();
}

/**
 * Строит один конспект из очереди. Вызывается по cron (POST /api/cron/recordings).
 * Возвращает public_id записи или null, если очередь пуста.
 */
export async function processNextSummary(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  fetchImpl: typeof fetch = fetch,
  now = new Date(),
): Promise<{ id: string; status: "done" | "pending" | "failed" } | null> {
  if (!config.serverFeatures.includes("summary") || !summaryConfigured(config)) {
    return null;
  }
  // Захватываем задачу атомарно: параллельный запуск cron не возьмёт её второй раз. Задачу, которая
  // «зависла» больше часа (процесс перезапустили посреди работы), берём снова.
  const rows = await db.query<{ public_id: string; user_id: string | null; room: string; audio_key: string; attempts: number }>(
    `UPDATE recordings SET summary_attempts = summary_attempts + 1, summary_status = 'processing', summary_started_at = $1
      WHERE public_id = (
        SELECT public_id FROM recordings
         WHERE audio_key IS NOT NULL AND expires_at > $1 AND summary_attempts < $3
           AND (summary_status = 'pending' OR (summary_status = 'processing' AND summary_started_at < $2))
         ORDER BY created_at LIMIT 1
      )
      RETURNING public_id, user_id::text AS user_id, room, audio_key, summary_attempts AS attempts`,
    [now, new Date(now.getTime() - 60 * 60_000), SUMMARY_MAX_ATTEMPTS],
  );
  const job = rows[0];

  if (!job) {
    return null;
  }
  try {
    const transcript = await transcribe(config, presignUrl(config.s3, "GET", job.audio_key, { now, expiresSec: 3600 }), fetchImpl);

    if (!transcript) {
      throw new SummaryError("На записи не удалось распознать речь", false);
    }
    const summary = await summarize(config, transcript, fetchImpl);

    await db.query(
      "UPDATE recordings SET summary_status = 'done', summary = $2, transcript = $3, summary_error = NULL WHERE public_id = $1",
      [job.public_id, summary, transcript],
    );
    const user = job.user_id ? await getUserById(db, job.user_id) : null;

    if (user) {
      await sendSafely(
        mailer,
        renderMail(
          user,
          `Конспект встречи ${job.room}`,
          [summary, "Конспект составлен автоматически по записи и может содержать неточности."],
          { label: "Открыть в кабинете", url: `${config.appUrl}/account/recordings` },
        ),
      );
    }

    await notifyCrmAboutRecording(db, config, job.room, { kind: "summary", summary }, fetchImpl);

    return { id: job.public_id, status: "done" };
  } catch (error) {
    const retry = !(error instanceof SummaryError && !error.retryable) && job.attempts < SUMMARY_MAX_ATTEMPTS;
    const message = error instanceof SummaryError && !error.retryable ? error.message : "Не удалось составить конспект";

    console.error("summary failed", job.public_id, error);
    await db.query("UPDATE recordings SET summary_status = $2, summary_error = $3 WHERE public_id = $1", [
      job.public_id,
      retry ? "pending" : "failed",
      retry ? null : message,
    ]);

    return { id: job.public_id, status: retry ? "pending" : "failed" };
  }
}
