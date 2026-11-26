import { randomBytes } from "node:crypto";

/**
 * Клиент API ЮKassa (https://yookassa.ru/developers/api) — только то,
 * что нужно для подписок: создание платежа и получение его статуса.
 */

export type YooPaymentStatus = "pending" | "waiting_for_capture" | "succeeded" | "canceled";

export interface YooAmount {
  value: string;
  currency: "RUB";
}

export interface YooReceiptItem {
  description: string;
  quantity: string;
  amount: YooAmount;
  vat_code: number;
  payment_mode: "full_payment";
  payment_subject: "service";
}

export interface CreatePaymentRequest {
  amount: YooAmount;
  capture: true;
  description: string;
  /** Первая оплата: перенаправление пользователя на страницу ЮKassa. */
  confirmation?: { type: "redirect"; return_url: string };
  /** Сохранить карту для автосписаний. */
  save_payment_method?: boolean;
  /** Автосписание с сохранённого способа оплаты. */
  payment_method_id?: string;
  /** Чек по 54-ФЗ. Для билетов организатор может отключить: чеки он формирует сам. */
  receipt?: { customer: { email: string }; items: YooReceiptItem[] };
  metadata: Record<string, string>;
}

export interface YooPayment {
  id: string;
  status: YooPaymentStatus;
  paid: boolean;
  amount: YooAmount;
  confirmation?: { type: string; confirmation_url?: string };
  payment_method?: { id: string; saved: boolean; type?: string; title?: string };
  cancellation_details?: { party: string; reason: string };
  metadata?: Record<string, string>;
}

export interface PaymentGateway {
  readonly kind: "yookassa" | "mock";
  createPayment(request: CreatePaymentRequest, idempotenceKey: string): Promise<YooPayment>;
  getPayment(id: string): Promise<YooPayment>;
}

export function rubToAmount(rub: number): YooAmount {
  return { value: rub.toFixed(2), currency: "RUB" };
}

export class YooKassaError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class YooKassaGateway implements PaymentGateway {
  readonly kind = "yookassa" as const;
  private readonly auth: string;

  constructor(
    shopId: string,
    secretKey: string,
    private readonly baseUrl = "https://api.yookassa.ru/v3",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.auth = "Basic " + Buffer.from(`${shopId}:${secretKey}`).toString("base64");
  }

  async createPayment(request: CreatePaymentRequest, idempotenceKey: string): Promise<YooPayment> {
    return this.call("POST", "/payments", request, idempotenceKey);
  }

  async getPayment(id: string): Promise<YooPayment> {
    return this.call("GET", `/payments/${encodeURIComponent(id)}`);
  }

  private async call(method: string, path: string, body?: unknown, idempotenceKey?: string): Promise<YooPayment> {
    const headers: Record<string, string> = { Authorization: this.auth };

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (idempotenceKey) {
      headers["Idempotence-Key"] = idempotenceKey;
    }
    const res = await this.fetchImpl(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");

      throw new YooKassaError(`ЮKassa ${method} ${path}: ${res.status} ${text.slice(0, 300)}`, res.status);
    }

    return (await res.json()) as YooPayment;
  }
}

/**
 * Заглушка для разработки и тестов: платежи живут в памяти,
 * подтверждение — страница /dev/pay/<id> кабинета.
 */
export class MockGateway implements PaymentGateway {
  readonly kind = "mock" as const;
  readonly payments = new Map<string, YooPayment>();
  readonly requests: CreatePaymentRequest[] = [];
  /** Следующее автосписание завершится отказом (для тестов). */
  failNextRecurring = false;

  constructor(private readonly appUrl: string) {}

  async createPayment(request: CreatePaymentRequest, idempotenceKey: string): Promise<YooPayment> {
    const existing = [...this.payments.values()].find((p) => p.metadata?.idempotence_key === idempotenceKey);

    if (existing) {
      return existing;
    }
    this.requests.push(request);
    const id = "mock_" + randomBytes(8).toString("hex");
    const recurring = Boolean(request.payment_method_id);
    const payment: YooPayment = {
      id,
      status: "pending",
      paid: false,
      amount: request.amount,
      metadata: { ...request.metadata, idempotence_key: idempotenceKey },
    };

    if (recurring) {
      const fail = this.failNextRecurring;

      this.failNextRecurring = false;
      payment.status = fail ? "canceled" : "succeeded";
      payment.paid = !fail;
      payment.payment_method = { id: request.payment_method_id!, saved: true, type: "bank_card" };
      if (fail) {
        payment.cancellation_details = { party: "payment_network", reason: "insufficient_funds" };
      }
    } else {
      payment.confirmation = { type: "redirect", confirmation_url: `${this.appUrl}/dev/pay/${id}` };
      if (request.save_payment_method) {
        payment.payment_method = { id: "pm_" + id, saved: false, type: "bank_card", title: "Тестовая карта *4444" };
      }
    }
    this.payments.set(id, payment);

    return payment;
  }

  async getPayment(id: string): Promise<YooPayment> {
    const payment = this.payments.get(id);

    if (!payment) {
      throw new YooKassaError(`mock payment ${id} not found`, 404);
    }

    return payment;
  }

  /** Имитирует действие пользователя на странице оплаты. */
  complete(id: string, success: boolean): YooPayment {
    const payment = this.payments.get(id);

    if (!payment) {
      throw new YooKassaError(`mock payment ${id} not found`, 404);
    }
    if (payment.status === "pending") {
      payment.status = success ? "succeeded" : "canceled";
      payment.paid = success;
      if (success && payment.payment_method) {
        payment.payment_method.saved = true;
      }
      if (!success) {
        payment.cancellation_details = { party: "merchant", reason: "canceled_by_merchant" };
      }
    }

    return payment;
  }
}
