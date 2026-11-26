import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { accessWebinar } from "@/lib/tickets";
import { getWebinarByRoom } from "@/lib/webinars";

const MESSAGES: Record<string, string> = {
  invalid: "Ссылка не работает: возможно, вы запросили новую — откройте ссылку из последнего письма.",
  pending: "Оплата билета ещё не подтверждена. Обновите страницу через минуту.",
  plan: "Вебинар сейчас недоступен.",
};

/**
 * Личная ссылка зрителя из письма: отмечает посещение и отправляет на вебинар (платный — с JWT зрителя).
 * 303 с no-store: ссылка с токеном не должна кешироваться.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const db = await getDb();
  const result = await accessWebinar(db, getConfig(), token, room => getWebinarByRoom(db, room));

  if ("error" in result) {
    return new Response(
      `<!doctype html><meta charset="utf-8"><title>Вебинар — Чусофт встреча</title>` +
        `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 16px">` +
        `<h1>Не получилось войти</h1><p>${MESSAGES[result.error]}</p></body>`,
      { status: result.error === "invalid" ? 404 : 409, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
    );
  }

  return new Response(null, { status: 303, headers: { Location: result.url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
