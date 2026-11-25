"use client";

import { useActionState } from "react";

import { type FeedFormState, type FormState, rotateFeedAction, scheduleMeetingAction } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function ScheduleForm({ hasPersonalRoom, defaultStart }: { hasPersonalRoom: boolean; defaultStart: string }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(scheduleMeetingAction, undefined);
  const errors = state?.fieldErrors ?? {};

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="s-title">Название</label>
        <input id="s-title" name="title" type="text" maxLength={120} placeholder="Планёрка отдела продаж" required />
        <FieldError errors={errors.title} />
      </div>
      <div className="row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="s-start">Начало (по Москве)</label>
          <input id="s-start" name="startsAt" type="datetime-local" defaultValue={defaultStart} required />
          <FieldError errors={errors.startsAt} />
        </div>
        <div className="field">
          <label htmlFor="s-duration">Длительность</label>
          <select id="s-duration" name="durationMin" defaultValue="60">
            <option value="15">15 мин</option>
            <option value="30">30 мин</option>
            <option value="45">45 мин</option>
            <option value="60">1 час</option>
            <option value="90">1,5 часа</option>
            <option value="120">2 часа</option>
            <option value="180">3 часа</option>
          </select>
        </div>
      </div>
      {hasPersonalRoom ? (
        <label className="check">
          <input type="checkbox" name="usePersonalRoom" />
          <span>В моей постоянной комнате</span>
        </label>
      ) : null}
      <div className="field">
        <label htmlFor="s-guests">Пригласить участников (email через запятую, до 20)</label>
        <textarea id="s-guests" name="guests" rows={2} placeholder="anna@example.ru, oleg@example.ru" />
        <FieldError errors={errors.guests ?? errors.usePersonalRoom} />
        <span className="muted" style={{ fontSize: 14 }}>
          Участники получат приглашение: Яндекс Почта и Gmail покажут кнопки ответа и добавят встречу в календарь.
        </span>
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Планируем…" : "Запланировать"}
      </button>
    </form>
  );
}

export function FeedForm({ hasFeed }: { hasFeed: boolean }) {
  const [state, action, pending] = useActionState<FeedFormState | undefined, FormData>(rotateFeedAction, undefined);

  return (
    <>
      {state?.url ? (
        <div className="alert ok">
          <p style={{ marginTop: 0 }}>Скопируйте ссылку — больше она показана не будет:</p>
          <code style={{ wordBreak: "break-all", userSelect: "all" }}>{state.url}</code>
        </div>
      ) : null}
      <form action={action}>
        <button type="submit" className={hasFeed ? "btn btn-secondary" : "btn"} disabled={pending}>
          {hasFeed ? "Создать новую ссылку (старая перестанет работать)" : "Получить ссылку для календаря"}
        </button>
      </form>
    </>
  );
}
