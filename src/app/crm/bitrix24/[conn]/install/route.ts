import { getConfig } from "@/lib/config";
import { bitrixInstallHtml, getCrmConnection } from "@/lib/crm";
import { getDb } from "@/lib/db";

/**
 * Путь для первоначальной установки локального приложения Битрикс24. Портал открывает его во фрейме (POST);
 * страница сама регистрирует встройки через BX24.callMethod и вызывает BX24.installFinish().
 */
async function handle(_request: Request, ctx: { params: Promise<{ conn: string }> }) {
  const connection = await getCrmConnection(await getDb(), (await ctx.params).conn);

  if (!connection || connection.kind !== "bitrix24") {
    return new Response("Not found", { status: 404 });
  }

  return new Response(bitrixInstallHtml(getConfig(), connection), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export const GET = handle;
export const POST = handle;
