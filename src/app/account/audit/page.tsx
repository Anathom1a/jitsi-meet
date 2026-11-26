import Link from "next/link";
import { redirect } from "next/navigation";

import { AUDIT_PAGE_SIZE, AUDIT_RETENTION_DAYS, auditLabel, auditOrgOf, listAudit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Журнал действий — Чусофт встреча" };

function formatTime(date: Date): string {
  return date.toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function AuditPage() {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const isOrgOwner = (await auditOrgOf(db, user.id)) === user.id;
  const entries = isOrgOwner ? await listAudit(db, user.id) : [];

  return (
    <>
      <p>
        <Link href="/account/team">← Команда</Link>
      </p>
      <h1>Журнал действий</h1>
      {!isOrgOwner ? (
        <section className="card">
          <p style={{ margin: 0 }} className="muted">Журнал действий видит владелец команды.</p>
        </section>
      ) : (
        <>
          <p className="muted">
            Изменения команды, доменов, брендинга, ключей API, вебинаров и подписки. Показаны последние{" "}
            {AUDIT_PAGE_SIZE} записей, хранятся {AUDIT_RETENTION_DAYS} дней.{" "}
            {entries.length ? <a href="/account/audit/export">Скачать CSV</a> : null}
          </p>
          <section className="card">
            {entries.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Время (МСК)</th>
                    <th>Кто</th>
                    <th>Действие</th>
                    <th>IP</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(e => (
                    <tr key={e.id}>
                      <td className="muted">{formatTime(e.createdAt)}</td>
                      <td>{e.actorName ? <>{e.actorName} <span className="muted">{e.actorEmail}</span></> : "Система"}</td>
                      <td>
                        {auditLabel(e.action)}
                        {e.details ? <span className="muted">: {e.details}</span> : null}
                      </td>
                      <td className="muted">{e.ip ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p style={{ margin: 0 }} className="muted">Пока пусто.</p>
            )}
          </section>
        </>
      )}
    </>
  );
}
