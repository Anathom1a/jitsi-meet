"use client";

import { useActionState } from "react";

import { changePasswordAction, type FormState } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(changePasswordAction, undefined);
  const errors = state?.fieldErrors ?? {};

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="pw-current">Текущий пароль</label>
        <input id="pw-current" name="current" type="password" autoComplete="current-password" required />
        <FieldError errors={errors.current} />
      </div>
      <div className="field">
        <label htmlFor="pw-new">Новый пароль</label>
        <input id="pw-new" name="password" type="password" autoComplete="new-password" required />
        <FieldError errors={errors.password} />
      </div>
      <div className="field">
        <label htmlFor="pw-confirm">Повторите новый пароль</label>
        <input id="pw-confirm" name="confirm" type="password" autoComplete="new-password" required />
        <FieldError errors={errors.confirm} />
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Сохраняем…" : "Сменить пароль"}
      </button>
    </form>
  );
}
