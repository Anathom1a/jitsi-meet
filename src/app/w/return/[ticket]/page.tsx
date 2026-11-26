import type { Metadata } from "next";
import Link from "next/link";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { tryGetMailer } from "@/lib/mailer";
import { shopGatewayFactory } from "@/lib/ticketGateway";
import { getTicket, processTicketPayment } from "@/lib/tickets";
import { getWebinarByRoom } from "@/lib/webinars";

export const metadata: Metadata = { title: "Оплата билета — Чусофт встреча", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Возврат с оплаты ЮKassa: статус платежа проверяется запросом к ЮKassa организатора. */
export default async function TicketReturnPage({ params }: { params: Promise<{ ticket: string }> }) {
  const { ticket: publicId } = await params;
  const db = await getDb();
  let status: string | null = null;

  try {
    status = await processTicketPayment(db, getConfig(), tryGetMailer(), publicId, room => getWebinarByRoom(db, room),
      shopGatewayFactory());
  } catch (error) {
    console.error("ticket return check failed", publicId, error);
    status = "pending";
  }
  const ticket = await getTicket(db, publicId);

  return (
    <div className="card auth">
      <h1>Оплата билета</h1>
      {status === "active" ? (
        <div className="alert ok">
          Билет оплачен. Личная ссылка для входа отправлена на {ticket?.email}. Напомним за сутки и за час до начала.
        </div>
      ) : status === "canceled" ? (
        <>
          <div className="alert">Оплата не прошла.</div>
          {ticket ? <Link href={`/w/${ticket.room}`} className="btn">Попробовать снова</Link> : null}
        </>
      ) : status === "pending" ? (
        <div className="alert">
          Ждём подтверждения от банка. Обновите страницу через минуту — письмо со ссылкой придёт после оплаты.
        </div>
      ) : (
        <div className="alert">Билет не найден.</div>
      )}
    </div>
  );
}
