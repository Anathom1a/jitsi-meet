import Link from "next/link";
import { redirect } from "next/navigation";

import { removeTicketShopAction } from "../../actions";
import { CreateWebinarForm, TicketShopForm } from "../../ui/WebinarForms";

import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";
import { encryptionAvailable } from "@/lib/secretBox";
import { getCurrentUser } from "@/lib/session";
import { getTicketShop, shopWebhookUrl } from "@/lib/tickets";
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
  const config = getConfig();
  const [ account, webinars, shop ] = await Promise.all([
    getAccount(db, config, user.id),
    listWebinars(db, user.id),
    getTicketShop(db, user.id),
  ]);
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
            <li>
              Страница регистрации присылает зрителям личную ссылку и напоминания, а вам — отчёт о посещаемости.
              Платный вебинар продаёт билеты через вашу ЮKassa.
            </li>
          </ul>
        </section>
      </div>

      {account.plan.features.webinar ? (
        <section className="card" style={{ marginTop: 20 }}>
          <h2 style={{ marginTop: 0 }}>Приём оплаты за билеты</h2>
          <p className="muted">
            Деньги за билеты приходят напрямую в ваш магазин ЮKassa: Чусофт встреча не участвует в расчётах и не берёт
            комиссию. Нужны shopId и секретный ключ из личного кабинета ЮKassa (Интеграция → Ключи API). Ключ хранится
            зашифрованным.
          </p>
          {shop ? (
            <div className="row" style={{ gap: 8, marginBottom: 12 }}>
              <span>Подключён магазин <b>{shop.shopId}</b>.</span>
              <form action={removeTicketShopAction}>
                <button type="submit" className="btn-link">Отключить</button>
              </form>
            </div>
          ) : null}
          {encryptionAvailable(config.dataEncryptionKey) ? (
            <TicketShopForm connected={shop !== null} webhookUrl={shop ? shopWebhookUrl(config, shop) : null} />
          ) : (
            <p className="muted">Продажа билетов пока не настроена на сервере.</p>
          )}
        </section>
      ) : null}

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
                  <td className="muted">{w.priceRub ? `билет ${w.priceRub.toLocaleString("ru-RU")} ₽` : "бесплатный"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
