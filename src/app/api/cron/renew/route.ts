import { timingSafeEqual } from "node:crypto";

import { renewDueSubscriptions } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getGateway } from "@/lib/gateway";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Автопродление подписок. Вызывать по cron раз в час:
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://my.chusoft.ru/api/cron/renew
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!config.cronSecret) {
    return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  }
  if (!authorized(request.headers.get("authorization"), config.cronSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await renewDueSubscriptions(await getDb(), getGateway(), config);

  return Response.json(result);
}
