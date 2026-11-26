import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { tryGetMailer } from "@/lib/mailer";
import { shopGatewayFactory } from "@/lib/ticketGateway";
import { processTicketPayment, ticketIdByPayment } from "@/lib/tickets";
import { getWebinarByRoom } from "@/lib/webinars";

/**
 * HTTP-уведомления ЮKassa магазина организатора (адрес /api/tickets/webhook/<public_id магазина>).
 * Из тела берётся только id платежа: статус перепроверяется запросом к API магазина, поэтому поддельное
 * уведомление ничего не изменит.
 */
export async function POST(request: Request, ctx: { params: Promise<{ shop: string }> }) {
  const { shop } = await ctx.params;
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  const id = (body as { object?: { id?: unknown } } | null)?.object?.id;

  if (!/^[0-9a-f]{16}$/.test(shop) || typeof id !== "string" || !id || id.length > 100) {
    return Response.json({ error: "bad request" }, { status: 400 });
  }
  const db = await getDb();
  const ticketId = await ticketIdByPayment(db, shop, id);

  if (!ticketId) {
    return Response.json({ result: "ignored" });
  }
  try {
    const status = await processTicketPayment(db, getConfig(), tryGetMailer(), ticketId, room => getWebinarByRoom(db, room),
      shopGatewayFactory());

    return Response.json({ result: status });
  } catch (error) {
    console.error("ticket webhook failed", ticketId, error);

    return Response.json({ error: "temporary failure" }, { status: 500 });
  }
}
