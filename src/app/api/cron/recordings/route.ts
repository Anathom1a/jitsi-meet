import { timingSafeEqual } from "node:crypto";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { tryGetMailer } from "@/lib/mailer";
import { pruneRecordings } from "@/lib/recordings";
import { processNextSummary } from "@/lib/summary";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Записи встреч: удаление по сроку хранения и один ИИ-конспект из очереди. Вызывать раз в 5 минут:
 *   curl -fsS -m 2400 -X POST -H "Authorization: Bearer $CRON_SECRET" https://my.chusoft.ru/api/cron/recordings
 * Конспект длинной встречи строится минуты, поэтому запрос может идти долго.
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!config.cronSecret) {
    return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  }
  if (!authorized(request.headers.get("authorization"), config.cronSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const db = await getDb();
  // Удаляем по сроку и тогда, когда запись уже выключили: файлы не должны храниться дольше обещанного.
  const pruned = await pruneRecordings(db, config);
  const summary = await processNextSummary(db, config, tryGetMailer());

  return Response.json({ pruned, summary });
}
