import { timingSafeEqual } from "node:crypto";

import { getConfig } from "@/lib/config";
import { BOT_COMMANDS } from "@/lib/telegram/bot";
import { HttpTelegramClient } from "@/lib/telegram/client";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Однократная настройка бота после развёртывания:
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://my.chusoft.ru/api/telegram/setup
 * Регистрирует вебхук с секретом и список команд.
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!authorized(request.headers.get("authorization"), config.cronSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!config.telegramBotToken || !config.telegramWebhookSecret) {
    return Response.json({ error: "TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are required" }, { status: 503 });
  }
  const telegram = new HttpTelegramClient(config.telegramBotToken);
  const url = `${config.appUrl}/api/telegram/webhook`;

  await telegram.call("setWebhook", {
    url,
    secret_token: config.telegramWebhookSecret,
    allowed_updates: [ "message" ],
    drop_pending_updates: true,
  });
  await telegram.call("setMyCommands", { commands: BOT_COMMANDS });

  return Response.json({ ok: true, webhook: url });
}
