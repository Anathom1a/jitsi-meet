import { randomUUID } from "node:crypto";

import { isUserDeleted } from "./accountDeletion";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { getPlan, isPaid, isPlanId, type Plan, PLAN_ORDER, type PlanId } from "./plans";
import { DAY_MS, effectivePlanId, nextPeriodEnd, type Subscription } from "./subscription";
import type { Mailer } from "./mailer";
import { paymentSucceededMail, renewalFailedMail, sendSafely } from "./notifications";
import { getUserById, type User } from "./users";
import { type CreatePaymentRequest, type PaymentGateway, rubToAmount } from "./yookassa";

export interface PaymentRow {
  id: string;
  user_id: string;
  plan_id: string;
  kind: "initial" | "renewal";
  amount_kopecks: number;
  status: "pending" | "succeeded" | "canceled";
  provider_payment_id: string | null;
  created_at: Date;
}

export interface Account {
  subscription: Subscription | null;
  planId: PlanId;
  plan: Plan;
  inGracePeriod: boolean;
  /** Команда пользователя (если состоит). */
  team: { id: string; name: string; role: "owner" | "member" } | null;
  /** Тариф получен от команды, а не из собственной подписки. */
  viaTeam: boolean;
}

/** Тарифы владельца, которые распространяются на участников команды. */
export const TEAM_PLANS: PlanId[] = [ "business" ];

export class BillingError extends Error {
  constructor(
    message: string,
    readonly code: "plan" | "email-not-verified" | "provider" = "plan",
  ) {
    super(message);
  }
}

const PAYMENT_COLUMNS =
  "id::text AS id, user_id::text AS user_id, plan_id, kind, amount_kopecks, status, provider_payment_id, created_at";

export async function getSubscription(db: Db, userId: string): Promise<Subscription | null> {
  const rows = await db.query<Subscription>(
    `SELECT user_id::text AS user_id, plan_id, status, current_period_end, auto_renew, payment_method_id
       FROM subscriptions WHERE user_id = $1`,
    [userId],
  );

  return rows[0] ?? null;
}

export async function getAccount(db: Db, config: AppConfig, userId: string, now = new Date()): Promise<Account> {
  const subscription = await getSubscription(db, userId);
  const ownPlanId = effectivePlanId(subscription, now, config.graceDays);
  const membership = await db.query<{ id: string; name: string; role: "owner" | "member"; owner: string }>(
    `SELECT t.id::text AS id, t.name, m.role, t.owner_user_id::text AS owner
       FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1`,
    [userId],
  );
  const team = membership[0] ? { id: membership[0].id, name: membership[0].name, role: membership[0].role } : null;
  let planId = ownPlanId;
  let viaTeam = false;

  if (membership[0] && membership[0].role === "member") {
    const teamPlanId = effectivePlanId(await getSubscription(db, membership[0].owner), now, config.graceDays);

    if (TEAM_PLANS.includes(teamPlanId) && PLAN_ORDER.indexOf(teamPlanId) > PLAN_ORDER.indexOf(ownPlanId)) {
      planId = teamPlanId;
      viaTeam = true;
    }
  }
  const inGracePeriod = !viaTeam
    && subscription !== null && planId !== "free" && now.getTime() >= subscription.current_period_end.getTime();

  return { subscription, planId, plan: getPlan(planId), inGracePeriod, team, viaTeam };
}

export async function listPayments(db: Db, userId: string, limit = 20): Promise<PaymentRow[]> {
  return db.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [userId, limit],
  );
}

export async function getPaymentForUser(db: Db, userId: string, paymentId: string): Promise<PaymentRow | null> {
  if (!/^\d+$/.test(paymentId)) {
    return null;
  }
  const rows = await db.query<PaymentRow>(`SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1 AND user_id = $2`, [
    paymentId,
    userId,
  ]);

  return rows[0] ?? null;
}

function buildPaymentRequest(
  config: AppConfig,
  input: { user: User; plan: Plan; rowId: string; kind: PaymentRow["kind"] },
): CreatePaymentRequest {
  const amount = rubToAmount(input.plan.priceRub);
  const description = `Чусофт встреча — тариф «${input.plan.name}», ${config.periodDays} дней`;

  return {
    amount,
    capture: true,
    description,
    receipt: {
      customer: { email: input.user.email },
      items: [
        {
          description,
          quantity: "1.00",
          amount,
          vat_code: config.yookassaVatCode,
          payment_mode: "full_payment",
          payment_subject: "service",
        },
      ],
    },
    metadata: { payment_row_id: input.rowId, user_id: input.user.id, plan_id: input.plan.id, kind: input.kind },
  };
}

async function insertPayment(
  db: Db,
  input: { userId: string; plan: Plan; kind: PaymentRow["kind"]; now: Date },
) {
  const idempotenceKey = randomUUID();
  const rows = await db.query<{ id: string }>(
    `INSERT INTO payments (user_id, plan_id, kind, amount_kopecks, status, idempotence_key, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'pending', $5, $6, $6) RETURNING id::text AS id`,
    [input.userId, input.plan.id, input.kind, Math.round(input.plan.priceRub * 100), idempotenceKey, input.now],
  );

  return { rowId: rows[0].id, idempotenceKey };
}

/**
 * Первая оплата тарифа: создаёт платёж с сохранением карты и возвращает
 * адрес страницы ЮKassa, куда нужно отправить пользователя.
 */
export async function startCheckout(
  db: Db,
  gateway: PaymentGateway,
  config: AppConfig,
  input: { user: User; planId: string; now?: Date },
): Promise<{ paymentId: string; confirmationUrl: string }> {
  if (!isPlanId(input.planId) || !isPaid(getPlan(input.planId))) {
    throw new BillingError("Этот тариф нельзя оплатить");
  }
  // На этот адрес уходит чек по 54-ФЗ, поэтому он должен быть настоящим.
  if (!input.user.emailVerified) {
    throw new BillingError("Сначала подтвердите email", "email-not-verified");
  }
  const plan = getPlan(input.planId);
  const { rowId, idempotenceKey } = await insertPayment(db, {
    userId: input.user.id,
    plan,
    kind: "initial",
    now: input.now ?? new Date(),
  });
  const request = buildPaymentRequest(config, { user: input.user, plan, rowId, kind: "initial" });

  request.save_payment_method = true;
  request.confirmation = { type: "redirect", return_url: `${config.appUrl}/account/return?payment=${rowId}` };

  const payment = await gateway.createPayment(request, idempotenceKey);

  await db.query("UPDATE payments SET provider_payment_id = $1, updated_at = now() WHERE id = $2", [payment.id, rowId]);

  const confirmationUrl = payment.confirmation?.confirmation_url;

  if (!confirmationUrl) {
    throw new BillingError("ЮKassa не вернула страницу оплаты", "provider");
  }

  return { paymentId: rowId, confirmationUrl };
}

export type PaymentUpdateResult = "activated" | "canceled" | "pending" | "ignored";

/**
 * Применяет актуальный статус платежа. Статус всегда берётся из API ЮKassa,
 * а не из тела уведомления, поэтому поддельное уведомление ничего не активирует.
 * Повторные вызовы безопасны: строка платежа меняется только из pending.
 */
export async function processPaymentUpdate(
  db: Db,
  gateway: PaymentGateway,
  config: AppConfig,
  providerPaymentId: string,
  now = new Date(),
  /** Если передан — пользователь получит письмо об изменении (один раз на платёж). */
  mailer?: Mailer,
): Promise<PaymentUpdateResult> {
  const rows = await db.query<PaymentRow>(`SELECT ${PAYMENT_COLUMNS} FROM payments WHERE provider_payment_id = $1`, [
    providerPaymentId,
  ]);
  const row = rows[0];

  if (!row) {
    return "ignored";
  }
  const payment = await gateway.getPayment(providerPaymentId);

  if (payment.status === "succeeded") {
    const updated = await db.query<{ id: string }>(
      `UPDATE payments SET status = 'succeeded', updated_at = now()
        WHERE id = $1 AND status = 'pending' RETURNING id::text AS id`,
      [row.id],
    );

    if (updated.length === 0) {
      return "ignored";
    }
    if (await isUserDeleted(db, row.user_id)) {
      // Оплата завершилась после удаления аккаунта: подписку не создаём, деньги нужно вернуть вручную.
      console.error(`REFUND NEEDED: payment ${row.id} (${providerPaymentId}) succeeded for a deleted account`);

      return "ignored";
    }
    const existing = await getSubscription(db, row.user_id);
    // Продление того же тарифа добавляет период к текущему; смена тарифа начинает период заново.
    const samePlan = existing?.plan_id === row.plan_id;
    const periodEnd = nextPeriodEnd(samePlan ? existing!.current_period_end : null, now, config.periodDays);
    const methodId = payment.payment_method?.saved ? payment.payment_method.id : (existing?.payment_method_id ?? null);
    const autoRenew = row.kind === "initial" ? true : (existing?.auto_renew ?? true);

    await db.query(
      `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew, payment_method_id, updated_at)
       VALUES ($1, $2, 'active', $3, $4, $5, now())
       ON CONFLICT (user_id) DO UPDATE SET
         plan_id = EXCLUDED.plan_id,
         status = 'active',
         current_period_end = EXCLUDED.current_period_end,
         auto_renew = EXCLUDED.auto_renew,
         payment_method_id = EXCLUDED.payment_method_id,
         updated_at = now()`,
      [row.user_id, row.plan_id, periodEnd, autoRenew, methodId],
    );

    const user = mailer ? await getUserById(db, row.user_id) : null;

    if (user) {
      await sendSafely(
        mailer,
        paymentSucceededMail(config, user, {
          plan: getPlan(row.plan_id),
          amountRub: row.amount_kopecks / 100,
          periodEnd,
          kind: row.kind,
          autoRenew,
        }),
      );
    }

    return "activated";
  }

  if (payment.status === "canceled") {
    const updated = await db.query<{ id: string }>(
      `UPDATE payments SET status = 'canceled', updated_at = now()
        WHERE id = $1 AND status = 'pending' RETURNING id::text AS id`,
      [row.id],
    );

    if (updated.length > 0 && row.kind === "renewal") {
      // Письмо только при первой неудаче (active → past_due), повторные попытки молчат.
      const firstFailure = await db.query<{ current_period_end: Date }>(
        `UPDATE subscriptions SET status = 'past_due', updated_at = now()
          WHERE user_id = $1 AND status = 'active' RETURNING current_period_end`,
        [row.user_id],
      );
      const user = mailer && firstFailure[0] ? await getUserById(db, row.user_id) : null;

      if (user) {
        await sendSafely(
          mailer,
          renewalFailedMail(config, user, {
            plan: getPlan(row.plan_id),
            graceUntil: new Date(firstFailure[0].current_period_end.getTime() + config.graceDays * DAY_MS),
          }),
        );
      }
    }

    return updated.length > 0 ? "canceled" : "ignored";
  }

  return "pending";
}

/**
 * Автопродление: списывает оплату за следующий период с сохранённой карты
 * у подписок, которые заканчиваются в течение суток или уже в льготном периоде.
 * Не чаще одной попытки в 20 часов на пользователя. Запускать по cron раз в час.
 */
export async function renewDueSubscriptions(
  db: Db,
  gateway: PaymentGateway,
  config: AppConfig,
  now = new Date(),
  mailer?: Mailer,
): Promise<{ attempted: number; activated: number; failed: number }> {
  const due = await db.query<Subscription & { email: string; name: string; email_verified: boolean }>(
    `SELECT s.user_id::text AS user_id, s.plan_id, s.status, s.current_period_end, s.auto_renew,
            s.payment_method_id, u.email, u.name, (u.email_verified_at IS NOT NULL) AS email_verified
       FROM subscriptions s JOIN users u ON u.id = s.user_id
      WHERE s.auto_renew
        AND s.payment_method_id IS NOT NULL
        AND s.current_period_end <= $1
        AND s.current_period_end > $2
        AND NOT EXISTS (
          SELECT 1 FROM payments p
           WHERE p.user_id = s.user_id AND p.kind = 'renewal'
             AND (p.status = 'pending' OR p.created_at > $3))`,
    [
      new Date(now.getTime() + DAY_MS),
      new Date(now.getTime() - config.graceDays * DAY_MS),
      new Date(now.getTime() - 20 * 60 * 60 * 1000),
    ],
  );
  const result = { attempted: 0, activated: 0, failed: 0 };

  for (const sub of due) {
    const plan = getPlan(sub.plan_id);

    if (!isPaid(plan)) {
      continue;
    }
    const user: User = {
      id: String(sub.user_id),
      email: sub.email,
      name: sub.name,
      emailVerified: sub.email_verified,
    };
    const { rowId, idempotenceKey } = await insertPayment(db, { userId: user.id, plan, kind: "renewal", now });
    const request = buildPaymentRequest(config, { user, plan, rowId, kind: "renewal" });

    request.payment_method_id = sub.payment_method_id!;
    result.attempted++;

    try {
      const payment = await gateway.createPayment(request, idempotenceKey);

      await db.query("UPDATE payments SET provider_payment_id = $1, updated_at = now() WHERE id = $2", [
        payment.id,
        rowId,
      ]);
      const outcome = await processPaymentUpdate(db, gateway, config, payment.id, now, mailer);

      if (outcome === "activated") {
        result.activated++;
      } else if (outcome === "canceled") {
        result.failed++;
      }
    } catch (error) {
      // Платёж не создан: помечаем попытку неудачной, следующая — через 20 часов.
      await db.query("UPDATE payments SET status = 'canceled', updated_at = now() WHERE id = $1", [rowId]);
      await db.query("UPDATE subscriptions SET status = 'past_due', updated_at = now() WHERE user_id = $1", [user.id]);
      result.failed++;
      console.error("renewal failed", user.id, error);
    }
  }

  return result;
}

/** Выключает или включает автопродление. Оплаченный период сохраняется. */
export async function setAutoRenew(db: Db, userId: string, enabled: boolean): Promise<void> {
  await db.query("UPDATE subscriptions SET auto_renew = $1, updated_at = now() WHERE user_id = $2", [enabled, userId]);
}
