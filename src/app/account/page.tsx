import { redirect } from "next/navigation";

import { checkout, createMeeting, resendVerification, toggleAutoRenew } from "../actions";
import { PlanCard } from "../ui/PlanCard";

import { getAccount, listPayments } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatRub, getPlan, PLAN_ORDER, PLANS } from "@/lib/plans";
import { getCurrentUser } from "@/lib/session";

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
  const { subscription, plan, planId, inGracePeriod } = await getAccount(db, config, user.id);
  const payments = await listPayments(db, user.id);
  const hasPaidPeriod = subscription !== null && planId !== "free";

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
          {hasPaidPeriod && subscription ? (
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
