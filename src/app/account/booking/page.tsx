import Link from "next/link";
import { redirect } from "next/navigation";

import { cancelBookingAction } from "../../actions";
import { type BookingSettings, BookingSettingsForm } from "../../ui/BookingForms";

import { getAccount } from "@/lib/billing";
import { DEFAULT_HOURS, getBookingPage, listBookings } from "@/lib/booking";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Онлайн-запись — Чусофт встреча" };

export default async function BookingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const config = getConfig();
  const [ account, page, bookings ] = await Promise.all([
    getAccount(db, config, user.id),
    getBookingPage(db, user.id),
    listBookings(db, user.id),
  ]);
  const params = await searchParams;
  const settings: BookingSettings = {
    slug: page?.slug ?? "",
    title: page?.title ?? "Консультация",
    description: page?.description ?? "",
    durationMin: page?.durationMin ?? 60,
    bufferMin: page?.bufferMin ?? 10,
    minNoticeMin: page?.minNoticeMin ?? 120,
    horizonDays: page?.horizonDays ?? 30,
    enabled: page?.enabled ?? true,
    hours: (page?.hours ?? DEFAULT_HOURS).map(day => day[0] ?? null),
  };

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Онлайн-запись клиентов</h1>
      <p className="muted">
        Страница со свободными окнами по вашим рабочим часам: клиент выбирает время, оставляет имя и email и получает
        ссылку на видеовстречу. Записи появляются в календаре кабинета, вы и клиент получаете напоминания. Время, занятое
        запланированными встречами, клиентам не показывается.
      </p>
      {params.notice === "canceled" ? <div className="alert ok">Запись отменена, клиенту отправлено письмо.</div> : null}

      {!account.plan.features.booking ? (
        <section className="card">
          <p style={{ marginTop: 0 }} className="muted">Онлайн-запись доступна на тарифах «Про» и «Бизнес».</p>
          <Link href="/account" className="btn">Выбрать тариф</Link>
        </section>
      ) : (
        <div className="grid-2">
          <BookingSettingsForm settings={settings} appUrl={config.appUrl} />
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Ближайшие записи</h2>
            {page ? (
              <p>
                Ссылка для клиентов: <a href={`/book/${page.slug}`}>{config.appUrl}/book/{page.slug}</a>
                {page.enabled ? null : <span className="badge" style={{ marginLeft: 8 }}>закрыта</span>}
              </p>
            ) : null}
            {bookings.length ? (
              <table>
                <tbody>
                  {bookings.map(b => (
                    <tr key={b.publicId}>
                      <td>
                        <b>{formatMoscow(b.startsAt)}</b>
                        <div>
                          {b.clientName} <span className="muted">{b.clientEmail}</span>
                        </div>
                        {b.comment ? <div className="muted" style={{ fontSize: 14 }}>{b.comment}</div> : null}
                      </td>
                      <td>
                        <a href={`/meet/${b.room}`} className="btn btn-secondary">Войти</a>
                      </td>
                      <td>
                        <form action={cancelBookingAction}>
                          <input type="hidden" name="id" value={b.publicId} />
                          <button type="submit" className="btn-link">Отменить</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted" style={{ marginBottom: 0 }}>Записей пока нет.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
