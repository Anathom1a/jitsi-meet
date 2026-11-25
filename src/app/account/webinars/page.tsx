import Link from "next/link";
import { redirect } from "next/navigation";

import { CreateWebinarForm } from "../../ui/WebinarForms";

import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";
import { getCurrentUser } from "@/lib/session";
import { listWebinars, MAX_SPEAKERS } from "@/lib/webinars";

export const metadata = { title: "Вебинары — Чусофт встреча" };

/** Завтра в 12:00 по Москве в формате input datetime-local. */
function defaultStart(now = new Date()): string {
  const msk = new Date(now.getTime() + 3 * 60 * 60 * 1000 + 24 * 60 * 60 * 1000);

  return `${msk.toISOString().slice(0, 10)}T12:00`;
}

export default async function WebinarsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const [ account, webinars ] = await Promise.all([ getAccount(db, getConfig(), user.id), listWebinars(db, user.id) ]);
  const params = await searchParams;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Вебинары</h1>
      {params.notice === "deleted" ? <div className="alert ok">Вебинар удалён.</div> : null}

      <div className="grid-2">
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Новый вебинар</h2>
          {account.plan.features.webinar ? (
            <CreateWebinarForm defaultStart={defaultStart()} maxSpeakers={MAX_SPEAKERS} />
          ) : (
            <>
              <p className="muted">Вебинары доступны на тарифе «Бизнес».</p>
              <Link href="/account" className="btn">
                Подключить «Бизнес»
              </Link>
            </>
          )}
        </section>

        <section className="card">
          <h2 style={{ marginTop: 0 }}>Как это работает</h2>
          <ul className="muted" style={{ paddingLeft: 18 }}>
            <li>Вы и спикеры выступаете в обычной комнате: видео, звук, демонстрация экрана.</li>
            <li>
              Зрители открывают ссылку для зрителей без регистрации: смотрят и слушают, пишут в чат и поднимают
              руку. Их может быть больше, чем участников по тарифу.
            </li>
            <li>Поднявшего руку зрителя можно пустить выступить — кнопкой в списке участников.</li>
          </ul>
        </section>
      </div>

      <h2>Мои вебинары</h2>
      {webinars.length === 0 ? (
        <p className="muted">Пока нет вебинаров.</p>
      ) : (
        <section className="card">
          <table>
            <tbody>
              {webinars.map(w => (
                <tr key={w.id}>
                  <td>
                    <Link href={`/webinar/${w.room}`}>{w.title}</Link>
                  </td>
                  <td className="muted">{w.startsAt ? formatMoscow(w.startsAt) : "время не назначено"}</td>
                  <td className="muted">спикеров: {w.speakers.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
