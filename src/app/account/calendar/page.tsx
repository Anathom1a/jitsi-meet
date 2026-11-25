import Link from "next/link";
import { redirect } from "next/navigation";

import { cancelScheduledAction } from "../../actions";
import { FeedForm, ScheduleForm } from "../../ui/CalendarForms";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { meetingUrl } from "@/lib/meet";
import { getRoomByUser } from "@/lib/personalRooms";
import { formatMoscow, googleCalendarUrl, hasFeed, listUpcoming, REMINDER_MIN } from "@/lib/schedule";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Календарь — Чусофт встреча" };

/** Ближайшие полчаса по Москве в формате input datetime-local. */
function defaultStart(now = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 60 * 60 * 1000 + 30 * 60 * 1000);

  msk.setUTCMinutes(msk.getUTCMinutes() < 30 ? 30 : 60, 0, 0);

  return msk.toISOString().slice(0, 16);
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const config = getConfig();
  const db = await getDb();
  const [ upcoming, personal, feed ] = await Promise.all([
    listUpcoming(db, user.id),
    getRoomByUser(db, user.id),
    hasFeed(db, user.id),
  ]);
  const params = await searchParams;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Календарь</h1>
      {params.notice === "canceled" ? (
        <div className="alert ok">Встреча отменена, участникам отправлена отмена.</div>
      ) : null}

      <div className="grid-2">
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Запланировать встречу</h2>
          <ScheduleForm hasPersonalRoom={personal !== null} defaultStart={defaultStart()} />
        </section>

        <section className="card">
          <h2 style={{ marginTop: 0 }}>Встречи в Яндекс Календаре</h2>
          <p className="muted">
            Личная ссылка-подписка: все запланированные встречи сами появятся в вашем календаре и будут обновляться.
          </p>
          <ol className="muted" style={{ paddingLeft: 18 }}>
            <li>Получите ссылку ниже и скопируйте её.</li>
            <li>
              Яндекс Календарь → «+» рядом с «Мои календари» → «Подписаться на календарь» → вставьте ссылку.
            </li>
            <li>Google, Apple и Outlook тоже принимают такую ссылку («Добавить по URL»).</li>
          </ol>
          <FeedForm hasFeed={feed} />
          <p className="muted" style={{ fontSize: 14, marginBottom: 0 }}>
            За {REMINDER_MIN} минут до встречи пришлём напоминание — в Telegram, если он подключён, иначе на почту.
          </p>
        </section>
      </div>

      <h2>Предстоящие встречи</h2>
      {upcoming.length === 0 ? (
        <p className="muted">Запланированных встреч нет.</p>
      ) : (
        <section className="card">
          <table>
            <thead>
              <tr>
                <th>Когда (МСК)</th>
                <th>Встреча</th>
                <th>Участники</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {upcoming.map(m => (
                <tr key={m.id}>
                  <td>
                    {formatMoscow(m.startsAt)}
                    <br />
                    <span className="muted">{m.durationMin} мин</span>
                  </td>
                  <td>
                    <b>{m.title}</b>
                    <br />
                    <a href={meetingUrl(config, m.room)}>{meetingUrl(config, m.room).replace(/^https?:\/\//, "")}</a>
                  </td>
                  <td>{m.guests.length ? m.guests.join(", ") : "—"}</td>
                  <td>
                    <div className="row">
                      <a href={`/meet/${m.room}`} className="btn">
                        Начать
                      </a>
                      <a href={`/account/calendar/${m.id}/ics`} className="btn btn-secondary">
                        .ics
                      </a>
                      <a href={googleCalendarUrl(config, m)} className="btn btn-secondary" target="_blank" rel="noreferrer">
                        Google
                      </a>
                      <form action={cancelScheduledAction}>
                        <input type="hidden" name="id" value={m.id} />
                        <button type="submit" className="btn-link">
                          Отменить
                        </button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
