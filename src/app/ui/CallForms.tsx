"use client";

import { useActionState, useEffect, useState } from "react";

import { type FormState, saveCallWidgetAction, startCallAction } from "../actions";

export function CallWidgetForm({ title, origins, enabled }: { title: string; origins: string; enabled: boolean }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(saveCallWidgetAction, undefined);

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="cw-title">Текст кнопки</label>
        <input id="cw-title" name="title" type="text" maxLength={40} defaultValue={title} />
      </div>
      <div className="field">
        <label htmlFor="cw-origins">Сайты, где будет кнопка (через запятую)</label>
        <input id="cw-origins" name="origins" type="text" maxLength={1000} defaultValue={origins} placeholder="https://romashka.ru" />
      </div>
      <label className="row" style={{ gap: 8, marginBottom: 16 }}>
        <input type="checkbox" name="enabled" defaultChecked={enabled} />
        Принимать звонки
      </label>
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Сохраняем…" : "Сохранить"}
      </button>
    </form>
  );
}

export function StartCallForm({ widget, page }: { widget: string; page: string }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(startCallAction, undefined);

  return (
    <form action={action} noValidate>
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <input type="hidden" name="w" value={widget} />
      <input type="hidden" name="page" value={page} />
      <div aria-hidden="true" style={{ position: "absolute", left: -10000, width: 1, height: 1, overflow: "hidden" }}>
        <label>
          Сайт
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <div className="field">
        <label htmlFor="cs-name">Как к вам обращаться</label>
        <input id="cs-name" name="name" type="text" maxLength={80} autoComplete="name" required />
      </div>
      <div className="field">
        <label htmlFor="cs-contact">Телефон или email — если не дозвонитесь, вам перезвонят</label>
        <input id="cs-contact" name="contact" type="text" maxLength={100} autoComplete="tel" />
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Соединяем…" : "Позвонить по видео"}
      </button>
      <p className="muted" style={{ fontSize: 13 }}>
        Звонок в браузере, без установки программ. Нажимая кнопку, вы соглашаетесь с{" "}
        <a href="https://chusoft.ru/dokumenty/politika" target="_blank" rel="noreferrer">политикой конфиденциальности</a>.
      </p>
    </form>
  );
}

interface Status {
  status: "waiting" | "accepted" | "missed" | "canceled";
  position: number;
  url?: string;
}

/** Ожидание оператора: опрос статуса раз в 3 секунды, при ответе — переход во встречу. */
export function CallWaiting({ token }: { token: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/call/status?t=${encodeURIComponent(token)}`, { cache: "no-store" });

        if (!res.ok) {
          setError(true);

          return;
        }
        const data = (await res.json()) as Status;

        if (stopped) {
          return;
        }
        setStatus(data);
        if (data.status === "accepted" && data.url) {
          window.location.href = data.url;

          return;
        }
        if (data.status === "waiting") {
          setTimeout(poll, 3000);
        }
      } catch {
        if (!stopped) {
          setTimeout(poll, 5000);
        }
      }
    };

    poll();

    return () => {
      stopped = true;
    };
  }, [token]);

  const cancel = async () => {
    await fetch(`/api/call/status?t=${encodeURIComponent(token)}`, { method: "DELETE" });
    setStatus({ status: "canceled", position: 0 });
  };

  if (error) {
    return <div className="alert">Звонок не найден.</div>;
  }
  if (!status || status.status === "waiting") {
    return (
      <>
        <p aria-live="polite">
          Соединяем с оператором…
          {status && status.position > 1 ? ` Перед вами в очереди: ${status.position - 1}.` : ""}
        </p>
        <p className="muted">Не закрывайте это окно: встреча откроется сама, как только оператор ответит.</p>
        <button type="button" className="btn-link" onClick={cancel}>
          Отменить звонок
        </button>
      </>
    );
  }
  if (status.status === "accepted") {
    return <p>Оператор ответил — открываем встречу…</p>;
  }

  return (
    <div className="alert">
      {status.status === "missed"
        ? "Сейчас никто не смог ответить. Если вы оставили контакты, вам перезвонят."
        : "Звонок отменён."}
    </div>
  );
}

interface WaitingCall {
  id: string;
  name: string;
  contact: string;
  pageUrl: string;
  createdAt: string;
}

/** Очередь для операторов: обновляется раз в 3 секунды, «Принять» — форма с server action. */
export function CallQueue({ acceptAction }: { acceptAction: (formData: FormData) => Promise<void> }) {
  const [calls, setCalls] = useState<WaitingCall[]>([]);

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const res = await fetch("/api/calls", { cache: "no-store" });

        if (res.ok && !stopped) {
          setCalls(((await res.json()) as { waiting: WaitingCall[] }).waiting);
        }
      } finally {
        if (!stopped) {
          setTimeout(poll, 3000);
        }
      }
    };

    poll();

    return () => {
      stopped = true;
    };
  }, []);

  if (!calls.length) {
    return <p className="muted" style={{ margin: 0 }}>Сейчас никто не ждёт. Страница обновляется сама.</p>;
  }

  return (
    <table>
      <tbody>
        {calls.map(c => (
          <tr key={c.id}>
            <td>
              <b>{c.name}</b>
              {c.contact ? <div className="muted">{c.contact}</div> : null}
              {c.pageUrl ? <div className="muted" style={{ fontSize: 13, wordBreak: "break-all" }}>{c.pageUrl}</div> : null}
            </td>
            <td className="muted">
              ждёт с {new Date(c.createdAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}
            </td>
            <td>
              <form action={acceptAction}>
                <input type="hidden" name="id" value={c.id} />
                <button type="submit" className="btn">Принять</button>
              </form>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
