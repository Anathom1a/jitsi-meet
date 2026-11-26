import Link from "next/link";
import { redirect } from "next/navigation";

import { PERIODS, periodRange } from "./period";

import { getDb } from "@/lib/db";
import { getMeetingParticipants, getStatsReport } from "@/lib/meetingStats";
import { getMeetingChat } from "@/lib/meetingSummary";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Статистика встреч — Чусофт встреча" };

function formatDateTime(date: Date | null): string {
  return date
    ? date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "medium", timeStyle: "short" })
    : "идёт";
}

function formatMinutes(min: number): string {
  if (min < 60) {
    return `${min} мин`;
  }

  return `${Math.floor(min / 60)} ч ${min % 60} мин`;
}

export default async function StatsPage({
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
  const report = await getStatsReport(db, user.id, period.from, period.to);
  const selected = typeof params.meeting === "string" ? params.meeting : undefined;
  const participants = selected ? await getMeetingParticipants(db, user.id, selected) : null;
  const chat = selected ? await getMeetingChat(db, user.id, selected) : null;
  const tiles = [
    { label: "Встреч", value: String(report.totals.meetings) },
    { label: "Общая длительность", value: formatMinutes(report.totals.totalMinutes) },
    { label: "Участник-минут", value: report.totals.participantMinutes.toLocaleString("ru-RU") },
    { label: "Разных участников", value: String(report.totals.uniqueParticipants) },
  ];

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Статистика встреч</h1>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 20 }}>
        <div className="row">
          {Object.entries(PERIODS).map(([key, p]) => (
            <Link
              key={key}
              href={`/account/stats?period=${key}`}
              className={key === period.key ? "btn" : "btn btn-secondary"}>
              {p.title}
            </Link>
          ))}
        </div>
<div className="row" style={{ gap: 8 }}>
          <Link href={`/account/attendance?period=${period.key}`} className="btn btn-secondary">
            Журнал посещаемости
          </Link>
          <a href={`/account/stats/export?period=${period.key}`} className="btn btn-secondary">
            Выгрузить в Excel
          </a>
        </div>
      </div>

      <div className="plans" style={{ marginBottom: 24 }}>
        {tiles.map(t => (
          <div key={t.label} className="card">
            <div className="muted">{t.label}</div>
            <div className="price">{t.value}</div>
          </div>
        ))}
      </div>

      {report.meetings.length === 0 ? (
        <div className="card">
          <p style={{ margin: 0 }}>
            За выбранный период встреч нет. Здесь появляются встречи, которые вы начали как организатор, в том числе
            из Telegram-бота и через встраивание на сайт.
          </p>
        </div>
      ) : (
        <section className="card">
          <table>
            <thead>
              <tr>
                <th>Начало</th>
                <th>Комната</th>
                <th>Длительность</th>
                <th>Участников</th>
                <th>Максимум сразу</th>
              </tr>
            </thead>
            <tbody>
              {report.meetings.map(m => (
                <tr key={m.id}>
                  <td>
                    <Link href={`/account/stats?period=${period.key}&meeting=${m.id}#participants`}>
                      {formatDateTime(m.startedAt)}
                    </Link>
                  </td>
                  <td>{m.room}</td>
                  <td>{m.endedAt ? formatMinutes(m.durationMin) : `идёт · ${formatMinutes(m.durationMin)}`}</td>
                  <td>{m.participants}</td>
                  <td>{m.peakParticipants}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {participants ? (
        <section className="card" id="participants" style={{ marginTop: 20 }}>
          <h2 style={{ marginTop: 0 }}>Участники</h2>
          <table>
            <thead>
              <tr>
                <th>Имя</th>
                <th>Вошёл</th>
                <th>Вышел</th>
                <th>Был во встрече</th>
              </tr>
            </thead>
            <tbody>
              {participants.map((p, i) => (
                <tr key={i}>
                  <td>
                    {p.name || "Без имени"}
                    {p.isAccount ? <span className="badge" style={{ marginLeft: 8 }}>аккаунт</span> : null}
                  </td>
                  <td>{formatDateTime(p.joinedAt)}</td>
                  <td>{formatDateTime(p.leftAt)}</td>
                  <td>{formatMinutes(p.minutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {chat && chat.length ? (
        <section className="card" id="chat" style={{ marginTop: 20 }}>
          <h2 style={{ marginTop: 0 }}>Чат встречи</h2>
          <div style={{ maxHeight: 480, overflowY: "auto" }}>
            {chat.map((m, i) => (
              <p key={i} style={{ margin: "0 0 8px", whiteSpace: "pre-wrap" }}>
                <span className="muted">
                  {m.ts.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" })}
                </span>{" "}
                <b>{m.name || "Без имени"}:</b> {m.text}
              </p>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
