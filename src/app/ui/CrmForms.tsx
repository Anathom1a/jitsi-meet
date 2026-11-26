"use client";

import { useActionState } from "react";

import { connectCrmAction, type FormState } from "../actions";

export function BitrixForm() {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(connectCrmAction, undefined);

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <input type="hidden" name="kind" value="bitrix24" />
      <div className="field">
        <label htmlFor="crm-b24">Входящий вебхук с правами «CRM»</label>
        <input id="crm-b24" name="webhook" type="password" autoComplete="off" maxLength={300}
          placeholder="https://romashka.bitrix24.ru/rest/1/abcd1234efgh5678/" required />
      </div>
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Проверяем…" : "Подключить Битрикс24"}
      </button>
    </form>
  );
}

export function AmoForm() {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(connectCrmAction, undefined);

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <input type="hidden" name="kind" value="amocrm" />
      <div className="row">
        <div className="field">
          <label htmlFor="crm-amo-acc">Аккаунт</label>
          <input id="crm-amo-acc" name="account" type="text" maxLength={100} placeholder="romashka.amocrm.ru" required />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="crm-amo-token">Долгосрочный токен</label>
          <input id="crm-amo-token" name="token" type="password" autoComplete="off" maxLength={4000} required />
        </div>
      </div>
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Проверяем…" : "Подключить amoCRM"}
      </button>
    </form>
  );
}
