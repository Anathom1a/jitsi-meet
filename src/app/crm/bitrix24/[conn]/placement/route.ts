import { getConfig } from "@/lib/config";
import { bitrixPlacementHtml, getCrmConnection } from "@/lib/crm";
import { getDb } from "@/lib/db";

/**
 * Обработчик встройки «Создать видеовстречу» в карточке Битрикс24. Портал присылает POST с PLACEMENT и
 * PLACEMENT_OPTIONS ({"ID": "<id карточки>"}). Токен портала не используется: встречу создаёт страница кабинета,
 * куда пользователь входит сам.
 */
async function handle(request: Request, ctx: { params: Promise<{ conn: string }> }) {
  const connection = await getCrmConnection(await getDb(), (await ctx.params).conn);

  if (!connection || connection.kind !== "bitrix24") {
    return new Response("Not found", { status: 404 });
  }
  let placement = "";
  let options = "";

  if (request.method === "POST") {
    const form = await request.formData().catch(() => null);

    placement = String(form?.get("PLACEMENT") ?? "");
    options = String(form?.get("PLACEMENT_OPTIONS") ?? "");
  }

  return new Response(bitrixPlacementHtml(getConfig(), connection, placement, options), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export const GET = handle;
export const POST = handle;
