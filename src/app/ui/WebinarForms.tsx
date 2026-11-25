"use client";

import { useActionState } from "react";

import { addSpeakerAction, createWebinarAction, type FormState } from "../actions";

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
