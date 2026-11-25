import type { PlanId } from "./plans";
import { isPlanId } from "./plans";

export const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionStatus = "active" | "past_due";

export interface Subscription {
  user_id: string | number;
  plan_id: string;
  status: SubscriptionStatus;
  current_period_end: Date;
  auto_renew: boolean;
  payment_method_id: string | null;
}

/**
 * Тариф, которым пользователь может пользоваться сейчас.
 * - оплаченный период не закончился — тариф подписки (даже если автопродление выключено);
 * - автосписание не прошло (past_due) — тариф сохраняется graceDays дней после конца периода;
 * - иначе — бесплатный.
 */
export function effectivePlanId(sub: Subscription | null, now: Date, graceDays: number): PlanId {
  if (!sub || !isPlanId(sub.plan_id)) {
    return "free";
  }
  const end = sub.current_period_end.getTime();

  if (now.getTime() < end) {
    return sub.plan_id;
  }
  if (sub.status === "past_due" && sub.auto_renew && now.getTime() < end + graceDays * DAY_MS) {
    return sub.plan_id;
  }

  return "free";
}

/**
 * Конец нового периода после оплаты: продлеваем от текущего конца,
 * если он ещё не наступил, иначе — от текущего момента.
 */
export function nextPeriodEnd(currentEnd: Date | null, now: Date, periodDays: number): Date {
  const base = currentEnd && currentEnd.getTime() > now.getTime() ? currentEnd : now;

  return new Date(base.getTime() + periodDays * DAY_MS);
}
