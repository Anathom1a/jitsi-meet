import { getCallWidgetByPublicId, widgetScript } from "@/lib/callWidget";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";

/**
 * Скрипт кнопки «Позвонить нам»: <script src="https://my.chusoft.ru/widget/call.js?w=<id>" async></script>.
 * Кнопка показывается только на сайтах из списка владельца.
 */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("w") ?? "";
  const widget = await getCallWidgetByPublicId(await getDb(), id);
  const body = widget?.enabled ? widgetScript(getConfig(), widget) : "/* Чусофт встреча: кнопка выключена */\n";

  return new Response(body, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
