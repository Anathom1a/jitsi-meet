"use client";

import { useActionState } from "react";

import { changeEmail, type FormState } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function ChangeEmailForm() {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(changeEmail, undefined);

  if (state?.done) {
    return <div className="alert ok">{state.done}</div>;
  }

  return (
    <form action={action} noValidate>
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="new-email">Новый email</label>
        <input id="new-email" name="email" type="email" autoComplete="email" required />
        <FieldError errors={state?.fieldErrors?.email} />
      </div>
      <div className="field">
        <label htmlFor="current-password">Текущий пароль</label>
        <input id="current-password" name="password" type="password" autoComplete="current-password" required />
        <FieldError errors={state?.fieldErrors?.password} />
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Отправляем…" : "Сменить email"}
      </button>
    </form>
  );
}
