import { brandingForRoom } from "@/lib/branding";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";

/**
 * Брендинг комнаты для Jitsi: config.brandingDataUrl = "<APP_URL>/api/branding",
 * клиент добавляет ?conferenceFqn=<комната>. Запрос идёт из браузера с адреса встречи,
 * поэтому нужен CORS.
 */
export async function GET(request: Request) {
  const config = getConfig();
  const fqn = new URL(request.url).searchParams.get("conferenceFqn");
  const branding = await brandingForRoom(await getDb(), config, fqn);

  return Response.json(branding, {
    headers: {
      "Access-Control-Allow-Origin": new URL(config.meetUrl).origin,
      Vary: "Origin",
      // Короткий кеш: новый логотип появляется во встречах через минуту.
      "Cache-Control": "public, max-age=60",
    },
  });
}
