import { redirect } from "next/navigation";

import {
  checkout,
  connectMessengerAction,
  connectTelegram,
  disconnectMessengerAction,
  createMeeting,
  disconnectTelegram,
  releasePersonalRoom,
  resendVerification,
  toggleAutoRenew,
} from "../actions";
import { PersonalRoomForm } from "../ui/PersonalRoomForm";
import { PlanCard } from "../ui/PlanCard";

import { getAccount, listPayments } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getRoomByUser } from "@/lib/personalRooms";
import { recordingsEnabled } from "@/lib/recordings";
import { formatRub, getPlan, PLAN_ORDER, PLANS } from "@/lib/plans";
import { getCurrentUser } from "@/lib/session";
import { getMessengerLink, PLATFORM_NAMES } from "@/lib/messengers/bot";
import type { MessengerPlatform } from "@/lib/messengers/clients";
import { messengerConfigured } from "@/lib/messengers/registry";
import { getLinkByUser } from "@/lib/telegram/linking";

export const metadata = { title: "Кабинет — Чусофт встреча" };

const ERRORS: Record<string, string> = {
  room: "Название комнаты: латиница, цифры и дефис, от 3 до 64 символов.",
  consent: "Чтобы оплатить, отметьте согласие с офертой и автопродлением.",
  plan: "Этот тариф нельзя оплатить.",
  payment: "Не удалось создать платёж. Попробуйте ещё раз чуть позже.",
  verify: "Чтобы оплатить тариф, подтвердите email — на него придёт чек.",
  "verify-limit": "Письмо уже отправлялось несколько раз. Проверьте папку «Спам» или попробуйте через час.",
  mail: "Не удалось отправить письмо. Попробуйте ещё раз чуть позже.",
};

const NOTICES: Record<string, string> = {
  password: "Пароль изменён. На других устройствах нужно войти заново.",
  "verify-sent": "Письмо со ссылкой отправлено. Проверьте почту и папку «Спам».",
  "room-released": "Постоянная комната освобождена.",
  "telegram-unlinked": "Telegram отвязан.",
  "messenger-unlinked": "Бот отвязан.",
  "team-joined": "Вы присоединились к команде.",
  "team-left": "Вы вышли из команды.",
  "team-deleted": "Команда удалена.",
};

const PAYMENT_STATUS: Record<string, string> = {
  pending: "Ожидает оплаты",
  succeeded: "Оплачен",
  canceled: "Не прошёл",
};

function formatDate(date: Date): string {
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const params = await searchParams;
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;
  const notice = typeof params.notice === "string" ? NOTICES[params.notice] : undefined;
  const config = getConfig();
  const db = await getDb();
  const account = await getAccount(db, config, user.id);
  const { subscription, plan, planId, inGracePeriod } = account;
  const payments = await listPayments(db, user.id);
  const hasPaidPeriod = subscription !== null && planId !== "free";
  const personalRoom = await getRoomByUser(db, user.id);
  const telegramLink = await getLinkByUser(db, user.id);
  const messengers = await Promise.all(
    (["max", "vk"] as MessengerPlatform[])
      .filter(messengerConfigured)
      .map(async platform => ({ platform, link: await getMessengerLink(db, platform, user.id) })),
  );
  const meetHost = config.meetUrl.replace(/^https?:\/\//, "");

  return (
    <>
      <h1>Здравствуйте, {user.name}</h1>
      {error ? <div className="alert">{error}</div> : null}
      {notice ? <div className="alert ok">{notice}</div> : null}
      {!user.emailVerified ? (
        <div className="card row" style={{ marginBottom: 20, justifyContent: "space-between", borderColor: "#f3c27a" }}>
          <span>
            <span className="badge warn">Email не подтверждён</span> Мы отправили ссылку на <b>{user.email}</b>. Без
            подтверждения нельзя оплатить тариф — на этот адрес придёт чек.
          </span>
          <form action={resendVerification}>
            <button type="submit" className="btn btn-secondary">
              Отправить ещё раз
            </button>
          </form>
        </div>
      ) : null}

      <div className="grid-2">
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Новая встреча</h2>
          <p className="muted">
            Вы войдёте как организатор с возможностями тарифа «{plan.name}». Ссылку на встречу можно отправить гостям —
            им регистрация не нужна.
          </p>
          <form action={createMeeting} className="row">
            <input type="text" name="room" placeholder="Название (необязательно), например planerka" maxLength={64} />
            <button type="submit" className="btn">
              Начать встречу
            </button>
          </form>
        </section>

        <section className="card">
          <h2 style={{ marginTop: 0 }}>Ваш тариф: {plan.name}</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            {plan.maxParticipants ? `До ${plan.maxParticipants} участников` : "Без ограничения участников"} ·{" "}
            {plan.maxDurationMin ? `встреча до ${plan.maxDurationMin} минут` : "без ограничения по времени"}
          </p>
          {account.viaTeam && account.team ? (
            <p>Тариф «{plan.name}» предоставлен командой «{account.team.name}».</p>
          ) : hasPaidPeriod && subscription ? (
            <>
              {inGracePeriod ? (
                <p>
                  <span className="badge warn">Не удалось списать оплату</span> Тариф сохраняется на {config.graceDays}{" "}
                  дня после {formatDate(subscription.current_period_end)}. Мы повторим списание; проверьте карту.
                </p>
              ) : (
                <p>
                  {subscription.auto_renew
                    ? `Продлится автоматически ${formatDate(subscription.current_period_end)} — ${formatRub(getPlan(subscription.plan_id).priceRub)}.`
                    : `Оплачен до ${formatDate(subscription.current_period_end)}, автопродление выключено.`}
                </p>
              )}
              <form action={toggleAutoRenew}>
                <input type="hidden" name="enabled" value={subscription.auto_renew ? "false" : "true"} />
                <button type="submit" className="btn btn-secondary">
                  {subscription.auto_renew ? "Отключить автопродление" : "Включить автопродление"}
                </button>
              </form>
            </>
          ) : (
            <p>Подключите платный тариф, чтобы снять ограничение по времени и включить запись.</p>
          )}
        </section>
      </div>

      <section className="card" style={{ marginBottom: 32 }}>
        <h2 style={{ marginTop: 0 }}>Постоянная комната</h2>
        {personalRoom || planId !== "free" ? (
          <>
            <p className="muted">
              Личный адрес, который можно один раз дать коллегам и клиентам. Вы входите в комнату организатором,
              остальные — гостями. Зал ожидания и пароль включаются, когда вы заходите в комнату.
            </p>
            {personalRoom ? (
              <div className="row" style={{ marginBottom: 16 }}>
                <a href={`/meet/${personalRoom.name}`} className="btn">
                  Начать встречу в своей комнате
                </a>
                <span className="muted">
                  Ссылка для гостей: <b>{config.meetUrl}/{personalRoom.name}</b>
                </span>
              </div>
            ) : null}
            <PersonalRoomForm meetHost={meetHost} room={personalRoom} />
            {personalRoom ? (
              <form action={releasePersonalRoom} style={{ marginTop: 12 }}>
                <button type="submit" className="btn-link">
                  Освободить адрес
                </button>
              </form>
            ) : null}
          </>
        ) : (
          <p className="muted" style={{ marginBottom: 0 }}>
            Личный адрес вида {meetHost}/ivanov с залом ожидания и паролем — на тарифах «Про» и «Бизнес».
          </p>
        )}
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Команда</b>
          <span className="muted">
            {account.team
              ? ` — «${account.team.name}»${account.viaTeam ? ", тариф «Бизнес» от команды" : ""}.`
              : " — одна подписка «Бизнес» на сотрудников, приглашения по email."}
          </span>
        </span>
        <a href="/account/team" className="btn btn-secondary">
          {account.team ? "Управлять" : "Создать команду"}
        </a>
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Вебинары</b>
          <span className="muted">
            {account.plan.features.webinar
              ? " — вы и спикеры выступаете, зрители смотрят по ссылке без регистрации."
              : " — выступления для сотен зрителей на тарифе «Бизнес»."}
          </span>
        </span>
        <a href="/account/webinars" className="btn btn-secondary">
          {account.plan.features.webinar ? "Мои вебинары" : "Подробнее"}
        </a>
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Брендинг компании</b>
          <span className="muted">
            {account.plan.features.branding
              ? " — ваш логотип, фон и цвета во встречах компании."
              : " — логотип и цвета компании во встречах на тарифе «Бизнес»."}
          </span>
        </span>
        <a href="/account/branding" className="btn btn-secondary">
          {account.plan.features.branding && !account.viaTeam ? "Настроить" : "Подробнее"}
        </a>
      </section>

      {recordingsEnabled(config) ? (
        <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
          <span>
            <b>Записи встреч</b>
            <span className="muted"> — скачать запись{config.serverFeatures.includes("summary") ? " и прочитать ИИ-конспект" : ""}.</span>
          </span>
          <a href="/account/recordings" className="btn btn-secondary">
            Открыть записи
          </a>
        </section>
      ) : null}

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Календарь</b>
          <span className="muted"> — запланировать встречу, разослать приглашения, подписка для Яндекс Календаря.</span>
        </span>
        <a href="/account/calendar" className="btn btn-secondary">
          Открыть календарь
        </a>
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Онлайн-запись клиентов</b>
          <span className="muted">
            {account.plan.features.booking
              ? " — страница со свободными окнами: клиенты сами выбирают время и получают ссылку на встречу."
              : " — запись клиентов на консультации на тарифах «Про» и «Бизнес»."}
          </span>
        </span>
        <a href="/account/booking" className="btn btn-secondary">
          {account.plan.features.booking ? "Настроить" : "Подробнее"}
        </a>
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Статистика встреч</b>
          <span className="muted"> — сколько встреч, кто приходил и сколько был, выгрузка в Excel.</span>
        </span>
        <a href="/account/stats" className="btn btn-secondary">
          Открыть статистику
        </a>
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Telegram-бот</b>
          <span className="muted">
            {telegramLink
              ? ` — подключён${telegramLink.username ? ` (@${telegramLink.username})` : ""}. Команда /vstrecha создаёт встречу прямо в чате.`
              : " — создавайте встречи командой /vstrecha в личке или в рабочем чате."}
          </span>
        </span>
        <form action={telegramLink ? disconnectTelegram : connectTelegram}>
          <button type="submit" className={telegramLink ? "btn btn-secondary" : "btn"}>
            {telegramLink ? "Отвязать" : "Подключить Telegram"}
          </button>
        </form>
      </section>

      {messengers.map(({ platform, link }) => (
        <section key={platform} className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
          <span>
            <b>Бот в {PLATFORM_NAMES[platform]}</b>
            <span className="muted">
              {link
                ? " — подключён. Напишите боту «встреча», чтобы создать встречу."
                : " — создавайте встречи сообщением «встреча» в личке или в рабочем чате."}
            </span>
          </span>
          <form action={link ? disconnectMessengerAction : connectMessengerAction}>
            <input type="hidden" name="platform" value={platform} />
            <button type="submit" className={link ? "btn btn-secondary" : "btn"}>
              {link ? "Отвязать" : `Подключить ${PLATFORM_NAMES[platform]}`}
            </button>
          </form>
        </section>
      ))}

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Звонки с сайта</b>
          <span className="muted"> — кнопка «Позвонить нам»: посетитель сайта звонит по видео, вы принимаете в кабинете.</span>
        </span>
        <a href="/account/calls" className="btn btn-secondary">Открыть</a>
      </section>

      <section className="card row" style={{ marginBottom: 20, justifyContent: "space-between" }}>
        <span>
          <b>Битрикс24 и amoCRM</b>
          <span className="muted"> — кнопка «Создать видеовстречу» в карточке сделки, запись и конспект в карточке.</span>
        </span>
        <a href="/account/integrations" className="btn btn-secondary">
          {account.plan.features.crm ? "Подключить" : "Подробнее"}
        </a>
      </section>

      <section className="card row" style={{ marginBottom: 32, justifyContent: "space-between" }}>
        <span>
          <b>Встраивание на сайт</b>
          <span className="muted"> — встречи в вашем сайте, CRM или кабинете учеников через API и iframe.</span>
        </span>
        <a href="/account/developers" className="btn btn-secondary">
          Для разработчиков
        </a>
      </section>

      <h2>Тарифы</h2>
      <div className="plans" style={{ marginBottom: 32 }}>
        {PLAN_ORDER.map((id) => {
          const option = PLANS[id];
          const current = id === planId;

          return (
            <PlanCard key={id} plan={option} current={current}>
              {option.priceRub > 0 && !current && !user.emailVerified ? (
                <button type="button" className="btn" disabled style={{ width: "100%" }}>
                  Подтвердите email, чтобы оплатить
                </button>
              ) : null}
              {option.priceRub > 0 && !current && user.emailVerified ? (
                <form action={checkout}>
                  <input type="hidden" name="plan" value={id} />
                  <label className="check">
                    <input type="checkbox" name="consent" required />
                    <span>
                      Принимаю <a href={config.termsUrl}>оферту</a> и согласен на автопродление каждые{" "}
                      {config.periodDays} дней. Отключить можно в кабинете в любой момент.
                    </span>
                  </label>
                  <button type="submit" className="btn" style={{ width: "100%" }}>
                    Оплатить {formatRub(option.priceRub)}
                  </button>
                </form>
              ) : null}
            </PlanCard>
          );
        })}
      </div>

      {payments.length > 0 ? (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Платежи</h2>
          <table>
            <thead>
              <tr>
                <th>Дата</th>
                <th>Тариф</th>
                <th>Сумма</th>
                <th>Статус</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td>{formatDate(p.created_at)}</td>
                  <td>
                    {getPlan(p.plan_id).name}
                    {p.kind === "renewal" ? " (автопродление)" : ""}
                  </td>
                  <td>{formatRub(p.amount_kopecks / 100)}</td>
                  <td>{PAYMENT_STATUS[p.status] ?? p.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </>
  );
}
