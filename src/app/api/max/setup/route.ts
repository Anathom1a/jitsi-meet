import { timingSafeEqual } from "node:crypto";

import { getConfig } from "@/lib/config";
import { MaxClient } from "@/lib/messengers/clients";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Однократная настройка бота MAX после развёртывания:
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://my.chusoft.ru/api/max/setup
 * Подписывает вебхук (только https на порту 443, сертификат не самоподписанный) с секретом.
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!authorized(request.headers.get("authorization"), config.cronSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!config.maxBotToken || !/^[A-Za-z0-9_-]{5,256}$/.test(config.maxWebhookSecret)) {
    return Response.json({ error: "MAX_BOT_TOKEN and MAX_WEBHOOK_SECRET ([A-Za-z0-9_-]{5,256}) are required" }, { status: 503 });
  }
  const url = `${config.appUrl}/api/max/webhook`;

  await new MaxClient(config.maxBotToken).call("POST", "/subscriptions", {
    url,
    update_types: [ "message_created", "bot_started" ],
    secret: config.maxWebhookSecret,
  });

  return Response.json({ ok: true, webhook: url });
}
