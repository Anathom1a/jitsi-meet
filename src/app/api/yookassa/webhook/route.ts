import { processPaymentUpdate } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getGateway } from "@/lib/gateway";
import { tryGetMailer } from "@/lib/mailer";

/**
 * HTTP-уведомления ЮKassa (payment.succeeded, payment.canceled).
 * Тело уведомления используется только для id платежа: статус перепроверяется
 * запросом к API, поэтому поддельное уведомление ничего не изменит.
 * Дополнительно стоит ограничить доступ к этому адресу IP-адресами ЮKassa в nginx.
 */
export async function POST(request: Request) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  const id = (body as { object?: { id?: unknown } } | null)?.object?.id;

  if (typeof id !== "string" || id.length === 0 || id.length > 100) {
    return Response.json({ error: "payment id missing" }, { status: 400 });
  }

  try {
    const result = await processPaymentUpdate(await getDb(), getGateway(), getConfig(), id, new Date(), tryGetMailer());

    return Response.json({ result });
  } catch (error) {
    // 5xx — ЮKassa повторит уведомление позже.
    console.error("webhook failed", id, error);

    return Response.json({ error: "temporary failure" }, { status: 500 });
  }
}
