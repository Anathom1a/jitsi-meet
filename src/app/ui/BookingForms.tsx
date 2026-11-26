"use client";

import { useActionState } from "react";

import { type BookFormState, bookSlotAction, type FormState, saveBookingPageAction } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

const WEEKDAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];

export interface BookingSettings {
  slug: string;
  title: string;
  description: string;
  durationMin: number;
  bufferMin: number;
  minNoticeMin: number;
  horizonDays: number;
  enabled: boolean;
  /** Первый интервал каждого дня недели или null — выходной */
  hours: Array<[string, string] | null>;
}

export function BookingSettingsForm({ settings, appUrl }: { settings: BookingSettings; appUrl: string }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(saveBookingPageAction, undefined);
  const errors = state?.fieldErrors ?? {};

  return (
    <form action={action} className="card" noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="bk-slug">Адрес страницы</label>
        <div className="row" style={{ gap: 4, alignItems: "center" }}>
          <span className="muted">{appUrl}/book/</span>
          <input id="bk-slug" name="slug" type="text" maxLength={40} defaultValue={settings.slug} placeholder="ivanova" required />
        </div>
        <FieldError errors={errors.slug} />
      </div>
      <div className="field">
        <label htmlFor="bk-title">Название</label>
        <input id="bk-title" name="title" type="text" maxLength={100} defaultValue={settings.title}
          placeholder="Консультация психолога" required />
        <FieldError errors={errors.title} />
      </div>
      <div className="field">
        <label htmlFor="bk-desc">Описание для клиентов</label>
        <textarea id="bk-desc" name="description" maxLength={1000} rows={3} defaultValue={settings.description} />
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="bk-duration">Длительность</label>
          <select id="bk-duration" name="durationMin" defaultValue={String(settings.durationMin)}>
            {[15, 30, 45, 50, 60, 90, 120].map(m => (
              <option key={m} value={m}>{m} мин</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="bk-buffer">Перерыв между встречами</label>
          <select id="bk-buffer" name="bufferMin" defaultValue={String(settings.bufferMin)}>
            {[0, 5, 10, 15, 30].map(m => (
              <option key={m} value={m}>{m ? `${m} мин` : "без перерыва"}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="bk-notice">Не раньше чем за</label>
          <select id="bk-notice" name="minNoticeHours" defaultValue={String(Math.round(settings.minNoticeMin / 60))}>
            {[0, 1, 2, 4, 12, 24, 48].map(h => (
              <option key={h} value={h}>{h ? `${h} ч` : "в любой момент"}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="bk-horizon">Запись на</label>
          <select id="bk-horizon" name="horizonDays" defaultValue={String(settings.horizonDays)}>
            {[7, 14, 30, 60, 90].map(d => (
              <option key={d} value={d}>{d} дней вперёд</option>
            ))}
          </select>
        </div>
      </div>

      <h3>Рабочие часы (по Москве)</h3>
      <table>
        <tbody>
          {WEEKDAYS.map((day, i) => (
            <tr key={day}>
              <td>
                <label className="row" style={{ gap: 8 }}>
                  <input type="checkbox" name={`day${i}_on`} defaultChecked={settings.hours[i] !== null} />
                  {day}
                </label>
              </td>
              <td>
                <input type="time" name={`day${i}_from`} defaultValue={settings.hours[i]?.[0] ?? "10:00"} step={300} />
              </td>
              <td>
                <input type="time" name={`day${i}_to`} defaultValue={settings.hours[i]?.[1] ?? "18:00"} step={300} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <FieldError errors={errors.hours} />

      <label className="row" style={{ gap: 8, margin: "16px 0" }}>
        <input type="checkbox" name="enabled" defaultChecked={settings.enabled} />
        Запись открыта
      </label>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Сохраняем…" : "Сохранить"}
      </button>
    </form>
  );
}

export function BookForm({ slug, startsAt, label }: { slug: string; startsAt: string; label: string }) {
  const [state, action, pending] = useActionState<BookFormState | undefined, FormData>(bookSlotAction, undefined);
  const errors = state?.fieldErrors ?? {};

  if (state?.bookedAt) {
    return (
      <div className="alert ok">
        Вы записаны на {label}. Ссылка на встречу и приглашение в календарь отправлены на {state.done}. Отменить запись
        можно по ссылке из письма.
      </div>
    );
  }

  return (
    <form action={action} noValidate>
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="startsAt" value={startsAt} />
      <div aria-hidden="true" style={{ position: "absolute", left: -10000, width: 1, height: 1, overflow: "hidden" }}>
        <label>
          Сайт
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <div className="field">
        <label htmlFor="bf-name">Имя</label>
        <input id="bf-name" name="name" type="text" maxLength={80} autoComplete="name" required />
        <FieldError errors={errors.name} />
      </div>
      <div className="field">
        <label htmlFor="bf-email">Email — придёт ссылка на встречу</label>
        <input id="bf-email" name="email" type="email" maxLength={200} autoComplete="email" required />
        <FieldError errors={errors.email} />
      </div>
      <div className="field">
        <label htmlFor="bf-comment">Комментарий (необязательно)</label>
        <textarea id="bf-comment" name="comment" maxLength={1000} rows={3} />
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Записываем…" : `Записаться на ${label}`}
      </button>
      <p className="muted" style={{ fontSize: 13 }}>
        Нажимая кнопку, вы соглашаетесь с{" "}
        <a href="https://chusoft.ru/dokumenty/politika" target="_blank" rel="noreferrer">политикой конфиденциальности</a>: имя и
        email получит специалист, чтобы провести встречу.
      </p>
    </form>
  );
}
