import { timingSafeEqual } from "node:crypto";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { fromMaxUpdate, handleMessengerMessage, type MaxUpdate } from "@/lib/messengers/bot";
import { getMessengerClient } from "@/lib/messengers/registry";

function secretMatches(header: string | null, secret: string): boolean {
  const expected = Buffer.from(secret);
  const actual = Buffer.from(header ?? "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Вебхук бота MAX. MAX передаёт секрет подписки в заголовке X-Max-Bot-Api-Secret. Отвечаем 200 и на ошибки
 * обработки: иначе MAX повторяет обновление до 10 раз, а через 8 часов без 200 отписывает бота.
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!secretMatches(request.headers.get("x-max-bot-api-secret"), config.maxWebhookSecret)) {
    return new Response("forbidden", { status: 403 });
  }
  let update: MaxUpdate;

  try {
    update = (await request.json()) as MaxUpdate;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  const message = fromMaxUpdate(update);
  const client = getMessengerClient("max");

  if (message && client) {
    try {
      await handleMessengerMessage(await getDb(), client, config, message);
    } catch (error) {
      console.error("max update failed", update.update_type, error);
    }
  }

  return Response.json({ ok: true });
}
