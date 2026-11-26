import { getConfig } from "@/lib/config";
import { amoWidgetZip, listCrmConnections } from "@/lib/crm";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

/** Архив виджета amoCRM для загрузки в «amoМаркет → Создать интеграцию». */
export async function GET() {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const connection = (await listCrmConnections(await getDb(), user.id)).find(c => c.kind === "amocrm");

  if (!connection) {
    return new Response("Сначала подключите amoCRM", { status: 404 });
  }

  return new Response(new Uint8Array(amoWidgetZip(getConfig(), connection)), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="chusoft-meet-amocrm-widget.zip"',
      "Cache-Control": "no-store",
    },
  });
}
