import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { feedByToken } from "@/lib/schedule";

/**
 * Личная лента ICS для подписки в Яндекс Календаре, Google, Apple и Outlook:
 *   https://my.chusoft.ru/api/calendar/<token>.ics
 * Токен — секрет ссылки; в кабинете её можно пересоздать.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const ics = await feedByToken(await getDb(), getConfig(), token.replace(/\.ics$/, ""));

  if (!ics) {
    return new Response("not found", { status: 404 });
  }

  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex",
    },
  });
}
