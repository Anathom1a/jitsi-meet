"use client";

import { useActionState } from "react";

import {
  addSpeakerAction,
  createWebinarAction,
  type FormState,
  registerWebinarAction,
  type RegisterFormState,
  saveTicketShopAction,
} from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function CreateWebinarForm({ defaultStart, maxSpeakers }: { defaultStart: string; maxSpeakers: number }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(createWebinarAction, undefined);

  return (
    <form action={action} noValidate>
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="w-title">Название</label>
        <input id="w-title" name="title" type="text" maxLength={120} placeholder="Запуск нового продукта" required />
      </div>
      <div className="field">
        <label htmlFor="w-start">Начало (по Москве, необязательно)</label>
        <input id="w-start" name="startsAt" type="datetime-local" defaultValue={defaultStart} />
      </div>
      <div className="field">
        <label htmlFor="w-speakers">Спикеры (email через запятую, до {maxSpeakers})</label>
        <textarea id="w-speakers" name="speakers" rows={2} placeholder="anna@example.ru, oleg@example.ru" />
        <span className="muted" style={{ fontSize: 14 }}>
          Спикеры выступают вместе с вами. Они получат письмо и входят из кабинета с этим адресом.
        </span>
      </div>
      <div className="row" style={{ gap: 16, alignItems: "flex-end" }}>
        <label className="row" style={{ gap: 8, marginBottom: 16 }}>
          <input type="checkbox" name="paid" />
          Платный вход
        </label>
        <div className="field">
          <label htmlFor="w-price">Цена билета, ₽</label>
          <input id="w-price" name="priceRub" type="number" min={1} max={100000} step={1} placeholder="990" />
        </div>
        <div className="field">
          <label htmlFor="w-limit">Мест (необязательно)</label>
          <input id="w-limit" name="ticketLimit" type="number" min={1} step={1} placeholder="без ограничения" />
        </div>
      </div>
      <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>
        Платный вебинар зрители смотрят только по личной ссылке после оплаты. Платность выбирается при создании.
      </p>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Создаём…" : "Создать вебинар"}
      </button>
    </form>
  );
}

export function AddSpeakerForm({ room, disabled }: { room: string; disabled: boolean }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(addSpeakerAction, undefined);

  return (
    <>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <form action={action} className="row" noValidate>
        <input type="hidden" name="room" value={room} />
        <input type="text" name="email" placeholder="email спикера" maxLength={200} required disabled={disabled} />
        <button type="submit" className="btn btn-secondary" disabled={pending || disabled}>
          {pending ? "Добавляем…" : "Добавить спикера"}
        </button>
      </form>
    </>
  );
}

export function TicketShopForm({ connected, webhookUrl }: { connected: boolean; webhookUrl: string | null }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(saveTicketShopAction, undefined);
  const errors = state?.fieldErrors ?? {};

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="row">
        <div className="field">
          <label htmlFor="ts-shop">shopId</label>
          <input id="ts-shop" name="shopId" type="text" inputMode="numeric" maxLength={12} required />
          <FieldError errors={errors.shopId} />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="ts-key">Секретный ключ</label>
          <input id="ts-key" name="secretKey" type="password" autoComplete="off" maxLength={210} required
            placeholder={connected ? "сохранён — введите заново, чтобы заменить" : "live_…"} />
          <FieldError errors={errors.secretKey} />
        </div>
      </div>
      <div className="row" style={{ gap: 16 }}>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" name="sendReceipt" defaultChecked />
          Передавать данные для чека (54-ФЗ)
        </label>
        <div className="field">
          <label htmlFor="ts-vat">НДС в чеке</label>
          <select id="ts-vat" name="vatCode" defaultValue="1">
            <option value="1">без НДС</option>
            <option value="2">0%</option>
            <option value="3">10%</option>
            <option value="4">20%</option>
          </select>
        </div>
      </div>
      {webhookUrl ? (
        <p className="muted" style={{ fontSize: 14 }}>
          В настройках магазина ЮKassa → HTTP-уведомления укажите адрес <code>{webhookUrl}</code> и события
          payment.succeeded и payment.canceled.
        </p>
      ) : null}
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Проверяем ключ…" : connected ? "Заменить магазин" : "Подключить магазин"}
      </button>
    </form>
  );
}

export function RegisterWebinarForm({ room, priceRub }: { room: string; priceRub: number }) {
  const [state, action, pending] = useActionState<RegisterFormState | undefined, FormData>(registerWebinarAction, undefined);
  const errors = state?.fieldErrors ?? {};

  if (state?.registered) {
    return (
      <div className="alert ok">
        Готово! Личная ссылка для входа отправлена на {state.done}. Напомним за сутки и за час до начала.
      </div>
    );
  }

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <input type="hidden" name="room" value={room} />
      <div aria-hidden="true" style={{ position: "absolute", left: -10000, width: 1, height: 1, overflow: "hidden" }}>
        <label>
          Сайт
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <div className="field">
        <label htmlFor="rw-name">Имя</label>
        <input id="rw-name" name="name" type="text" maxLength={80} autoComplete="name" required />
        <FieldError errors={errors.name} />
      </div>
      <div className="field">
        <label htmlFor="rw-email">Email — придёт личная ссылка для входа</label>
        <input id="rw-email" name="email" type="email" maxLength={200} autoComplete="email" required />
        <FieldError errors={errors.email} />
      </div>
      <div className="row" style={{ gap: 12 }}>
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Подождите…" : priceRub > 0 ? `Оплатить ${priceRub.toLocaleString("ru-RU")} ₽` : "Зарегистрироваться"}
        </button>
        <button type="submit" name="resend" value="1" className="btn-link" disabled={pending}>
          Уже регистрировались? Прислать ссылку снова
        </button>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Нажимая кнопку, вы соглашаетесь с{" "}
        <a href="https://chusoft.ru/dokumenty/politika" target="_blank" rel="noreferrer">политикой конфиденциальности</a>: имя и
        email получит организатор вебинара.{priceRub > 0 ? " Оплата — через ЮKassa организатора, чек придёт на email." : ""}
      </p>
    </form>
  );
}
