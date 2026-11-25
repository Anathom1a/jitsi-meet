import { notFound } from "next/navigation";

import { completeMockPayment } from "../../../actions";

import { getGateway } from "@/lib/gateway";
import type { MockGateway } from "@/lib/yookassa";

export const metadata = { title: "Тестовая оплата — Чусофт встреча" };

/** Имитация страницы ЮKassa. Существует только пока ключи ЮKassa не заданы. */
export default async function MockPayPage({ params }: { params: Promise<{ id: string }> }) {
  const current = getGateway();

  // По kind, а не instanceof: в dev класс пересоздаётся при перезагрузке модулей.
  if (current.kind !== "mock") {
    notFound();
  }
  const gateway = current as MockGateway;
  const { id } = await params;
  const payment = gateway.payments.get(id);

  if (!payment) {
    notFound();
  }

  return (
    <div className="card auth">
      <span className="badge warn">Тестовый режим — ключи ЮKassa не заданы</span>
      <h1>Оплата {payment.amount.value} ₽</h1>
      <p className="muted">Здесь будет страница ЮKassa. Выберите результат оплаты:</p>
      <form action={completeMockPayment} className="row">
        <input type="hidden" name="id" value={id} />
        <button type="submit" name="result" value="success" className="btn">
          Оплатить
        </button>
        <button type="submit" name="result" value="cancel" className="btn btn-secondary">
          Отказаться
        </button>
      </form>
    </div>
  );
}
