import Link from "next/link";
import { redirect } from "next/navigation";

import { getPaymentForUser, processPaymentUpdate } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getGateway } from "@/lib/gateway";
import { tryGetMailer } from "@/lib/mailer";
import { getPlan } from "@/lib/plans";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Оплата — Чусофт встреча" };

/**
 * Сюда ЮKassa возвращает пользователя после оплаты. Статус проверяем сами,
 * не дожидаясь уведомления: так тариф включается сразу.
 */
export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const params = await searchParams;
  const db = await getDb();
  let payment = typeof params.payment === "string" ? await getPaymentForUser(db, user.id, params.payment) : null;

  if (!payment) {
    redirect("/account");
  }
  if (payment.status === "pending" && payment.provider_payment_id) {
    try {
      await processPaymentUpdate(
        db,
        getGateway(),
        getConfig(),
        payment.provider_payment_id,
        new Date(),
        tryGetMailer(),
      );
      payment = (await getPaymentForUser(db, user.id, payment.id)) ?? payment;
    } catch (error) {
      console.error("payment status check failed", error);
    }
  }
  const plan = getPlan(payment.plan_id);

  return (
    <div className="card auth">
      {payment.status === "succeeded" ? (
        <>
          <h1>Оплата прошла</h1>
          <div className="alert ok">Тариф «{plan.name}» подключён. Чек придёт на {user.email}.</div>
        </>
      ) : payment.status === "canceled" ? (
        <>
          <h1>Оплата не прошла</h1>
          <div className="alert">Деньги не списаны. Можно попробовать ещё раз или выбрать другую карту.</div>
        </>
      ) : (
        <>
          <h1>Проверяем оплату</h1>
          <p className="muted">Платёж ещё обрабатывается. Обновите страницу через минуту.</p>
        </>
      )}
      <Link href="/account" className="btn">
        В кабинет
      </Link>
    </div>
  );
}
