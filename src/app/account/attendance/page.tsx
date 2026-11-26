import Link from "next/link";
import { redirect } from "next/navigation";

import { PERIODS, periodRange } from "../stats/period";

import { attendanceJournal, attendanceRooms } from "@/lib/attendance";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Журнал посещаемости — Чусофт встреча" };

function shortDate(date: Date): string {
  return date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export default async function AttendancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const params = await searchParams;
  const period = periodRange(typeof params.period === "string" ? params.period : undefined);
  const db = await getDb();
  const rooms = await attendanceRooms(db, user.id, period.from, period.to);
  const room = typeof params.room === "string" && rooms.includes(params.room) ? params.room : null;
  const journal = await attendanceJournal(db, user.id, { room, from: period.from, to: period.to });
  const query = (extra: Record<string, string>) =>
    new URLSearchParams({ period: period.key, ...(room ? { room } : {}), ...extra }).toString();

  return (
    <>
      <p>
        <Link href="/account/stats">← Статистика</Link>
      </p>
      <h1>Журнал посещаемости</h1>
      <p className="muted">
        Кто был на ваших встречах и сколько минут — как классный журнал. Выберите комнату, например постоянную комнату
        занятий. «н» — не был.
      </p>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 20, gap: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {Object.entries(PERIODS).map(([key, p]) => (
            <Link key={key} href={`/account/attendance?${new URLSearchParams({ period: key, ...(room ? { room } : {}) })}`}
              className={key === period.key ? "btn" : "btn btn-secondary"}>
              {p.title}
            </Link>
          ))}
        </div>
        <form method="get" className="row" style={{ gap: 8 }}>
          <input type="hidden" name="period" value={period.key} />
          <select name="room" defaultValue={room ?? ""} aria-label="Комната">
            <option value="">Все комнаты</option>
            {rooms.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <button type="submit" className="btn btn-secondary">Показать</button>
        </form>
        {journal.rows.length ? (
          <a href={`/account/attendance/export?${query({})}`} className="btn btn-secondary">Выгрузить в Excel</a>
        ) : null}
      </div>

      {journal.meetings.length === 0 ? (
        <p className="muted">За этот период встреч нет.</p>
      ) : (
        <section className="card" style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Участник</th>
                {journal.meetings.map(m => (
                  <th key={m.id} title={`${m.room}, ${m.durationMin} мин`} style={{ whiteSpace: "nowrap" }}>
                    {shortDate(m.startedAt)}
                    {room ? null : <div className="muted" style={{ fontWeight: 400 }}>{m.room}</div>}
                  </th>
                ))}
                <th>Посещено</th>
                <th>Минут</th>
              </tr>
            </thead>
            <tbody>
              {journal.rows.map(r => (
                <tr key={r.key}>
                  <td>{r.name}</td>
                  {journal.meetings.map(m => (
                    <td key={m.id} className={m.id in r.minutes ? undefined : "muted"}>
                      {m.id in r.minutes ? r.minutes[m.id] : "н"}
                    </td>
                  ))}
                  <td>{r.attended} из {journal.meetings.length}</td>
                  <td>{r.totalMinutes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
