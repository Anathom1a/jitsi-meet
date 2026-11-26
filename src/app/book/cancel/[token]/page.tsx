import type { Metadata } from "next";

import { cancelBookingByClientAction } from "../../../actions";

import { getBookingByCancelToken } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";

export const metadata: Metadata = {
  title: "Отмена записи — Чусофт встреча",
  referrer: "no-referrer",
  robots: { index: false },
};

function isPast(date: Date, now = new Date()): boolean {
  return date.getTime() < now.getTime();
}

/** Отмена по ссылке из письма: кнопкой (POST), чтобы почтовые сканеры не отменяли запись сами. */
export default async function CancelBookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const booking = await getBookingByCancelToken(await getDb(), token);
  const done = (await searchParams).done === "1";

  return (
    <div className="card auth">
      <h1>Отмена записи</h1>
      {!booking ? (
        <div className="alert">Ссылка не работает.</div>
      ) : booking.canceledAt ? (
        <div className="alert ok">
          {done ? "Запись отменена." : "Эта запись уже отменена."} Специалист получил уведомление, время снова свободно.
        </div>
      ) : isPast(booking.startsAt) ? (
        <div className="alert">Встреча уже прошла.</div>
      ) : (
        <>
          <p>
            «{booking.pageTitle}», {booking.specialistName}
            <br />
            <b>{formatMoscow(booking.startsAt)}</b> по Москве
          </p>
          <form action={cancelBookingByClientAction}>
            <input type="hidden" name="token" value={token} />
            <button type="submit" className="btn">Отменить запись</button>
          </form>
        </>
      )}
    </div>
  );
}
