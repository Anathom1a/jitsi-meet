import { timingSafeEqual } from "node:crypto";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { fromVkEvent, handleMessengerMessage, type VkMessageNew } from "@/lib/messengers/bot";
import { getMessengerClient } from "@/lib/messengers/registry";

function secretMatches(value: unknown, secret: string): boolean {
  const expected = Buffer.from(secret);
  const actual = Buffer.from(typeof value === "string" ? value : "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Callback API сообщества VK. На событие confirmation отвечаем строкой подтверждения из настроек сообщества,
 * на остальные — «ok» (иначе VK повторяет запрос). Подлинность — по полю secret из настроек Callback API.
 */
export async function POST(request: Request) {
  const config = getConfig();
  let event: VkMessageNew;

  try {
    event = (await request.json()) as VkMessageNew;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (config.vkGroupId && event.group_id !== config.vkGroupId) {
    return new Response("forbidden", { status: 403 });
  }
  if (event.type === "confirmation") {
    return new Response(config.vkConfirmationCode, { headers: { "Content-Type": "text/plain" } });
  }
  if (!secretMatches(event.secret, config.vkCallbackSecret)) {
    return new Response("forbidden", { status: 403 });
  }
  const message = fromVkEvent(event);
  const client = getMessengerClient("vk");

  if (message && client) {
    try {
      await handleMessengerMessage(await getDb(), client, config, message);
    } catch (error) {
      console.error("vk event failed", event.type, error);
    }
  }

  return new Response("ok", { headers: { "Content-Type": "text/plain" } });
}
