import Link from "next/link";
import { redirect } from "next/navigation";

import { acceptCallAction } from "../../actions";
import { CallQueue, CallWidgetForm } from "../../ui/CallForms";

import { getAccount } from "@/lib/billing";
import { getCallWidget, listCalls, operatorOwnerOf } from "@/lib/callWidget";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { EMBED_PLANS } from "@/lib/embed";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Звонки с сайта — Чусофт встреча" };

const STATUS: Record<string, string> = { accepted: "принят", missed: "пропущен", canceled: "отменён посетителем" };

export default async function CallsPage({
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
  const owner = await operatorOwnerOf(db, user.id);
  const isOwner = owner === user.id;
  const [ account, widget, calls ] = await Promise.all([
    getAccount(db, config, owner),
    getCallWidget(db, owner),
    listCalls(db, user.id),
  ]);
  const allowed = EMBED_PLANS.includes(account.planId);
  const notice = (await searchParams).notice;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Звонки с сайта</h1>
      <p className="muted">
        Кнопка «Позвонить нам» на вашем сайте: посетитель называет себя и ждёт, операторы (вы и участники команды)
        получают уведомление в мессенджер и принимают звонок здесь. Кто первым нажал «Принять», тот и разговаривает.
      </p>
      {notice === "taken" ? <div className="alert">Звонок уже принял другой оператор или посетитель ушёл.</div> : null}

      {!allowed ? (
        <section className="card">
          <p style={{ marginTop: 0 }} className="muted">Кнопка «Позвонить нам» доступна на тарифе «Бизнес».</p>
          <Link href="/account" className="btn">Подключить «Бизнес»</Link>
        </section>
      ) : (
        <>
          <section className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>Ждут ответа</h2>
            {widget ? <CallQueue acceptAction={acceptCallAction} /> : <p className="muted" style={{ margin: 0 }}>Сначала настройте кнопку.</p>}
          </section>

          {isOwner ? (
            <section className="card" style={{ marginBottom: 20 }}>
              <h2 style={{ marginTop: 0 }}>Кнопка для сайта</h2>
              <CallWidgetForm
                title={widget?.title ?? "Позвонить нам"}
                origins={widget?.allowedOrigins.join(", ") ?? ""}
                enabled={widget?.enabled ?? true}
              />
              {widget ? (
                <>
                  <p>Вставьте код перед закрывающим тегом &lt;/body&gt; на страницах сайта:</p>
                  <code style={{ display: "block", wordBreak: "break-all", userSelect: "all" }}>
                    {`<script src="${config.appUrl}/widget/call.js?w=${widget.publicId}" async></script>`}
                  </code>
                </>
              ) : null}
            </section>
          ) : null}

          {calls.recent.length ? (
            <section className="card">
              <h2 style={{ marginTop: 0 }}>Последние звонки</h2>
              <table>
                <tbody>
                  {calls.recent.map(c => (
                    <tr key={c.publicId}>
                      <td>
                        {c.name}
                        {c.contact ? <span className="muted"> · {c.contact}</span> : null}
                      </td>
                      <td className="muted">
                        {c.createdAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" })}
                      </td>
                      <td className={c.status === "missed" ? undefined : "muted"}>
                        {STATUS[c.status]}
                        {c.operatorName ? ` (${c.operatorName})` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
