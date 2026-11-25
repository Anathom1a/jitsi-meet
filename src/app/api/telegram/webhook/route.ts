import { timingSafeEqual } from "node:crypto";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { handleUpdate, type TelegramUpdate } from "@/lib/telegram/bot";
import { getTelegram } from "@/lib/telegram/client";

function secretMatches(header: string | null, secret: string): boolean {
  const expected = Buffer.from(secret);
  const actual = Buffer.from(header ?? "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Вебхук Telegram. Telegram подписывает запросы секретом из setWebhook (secret_token) в заголовке
 * X-Telegram-Bot-Api-Secret-Token. На ошибки обработки отвечаем 200, чтобы Telegram не повторял
 * одно и то же обновление бесконечно; ошибка остаётся в логе.
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!secretMatches(request.headers.get("x-telegram-bot-api-secret-token"), config.telegramWebhookSecret)) {
    return new Response("forbidden", { status: 403 });
  }
  let update: TelegramUpdate;

  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  try {
    await handleUpdate(await getDb(), getTelegram(), config, update);
  } catch (error) {
    console.error("telegram update failed", update?.update_id, error);
  }

  return Response.json({ ok: true });
}
