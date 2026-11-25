"use client";

import Link from "next/link";
import { useActionState } from "react";

import { applyPasswordReset, forgotPassword, type FormState } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(forgotPassword, undefined);

  return (
    <div className="card auth">
      <h1>Восстановление пароля</h1>
      {state?.done ? (
        <>
          <div className="alert ok">{state.done}</div>
          <Link href="/login">Вернуться ко входу</Link>
        </>
      ) : (
        <>
          <p className="muted">Укажите email, с которым регистрировались. Пришлём ссылку для смены пароля.</p>
          {state?.error ? <div className="alert">{state.error}</div> : null}
          <form action={action} noValidate>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" name="email" type="email" autoComplete="email" required />
              <FieldError errors={state?.fieldErrors?.email} />
            </div>
            <button type="submit" className="btn" disabled={pending} style={{ width: "100%" }}>
              {pending ? "Отправляем…" : "Отправить ссылку"}
            </button>
          </form>
          <p className="muted" style={{ marginBottom: 0 }}>
            Вспомнили пароль? <Link href="/login">Войти</Link>
          </p>
        </>
      )}
    </div>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(applyPasswordReset, undefined);
  const errors = state?.fieldErrors ?? {};

  return (
    <div className="card auth">
      <h1>Новый пароль</h1>
      {state?.error ? (
        <div className="alert">
          {state.error} <Link href="/forgot-password">Запросить ссылку</Link>
        </div>
      ) : null}
      <form action={action} noValidate>
        <input type="hidden" name="token" value={token} />
        <div className="field">
          <label htmlFor="password">Новый пароль</label>
          <input id="password" name="password" type="password" autoComplete="new-password" required />
          <FieldError errors={errors.password} />
        </div>
        <div className="field">
          <label htmlFor="confirm">Повторите пароль</label>
          <input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
          <FieldError errors={errors.confirm} />
        </div>
        <button type="submit" className="btn" disabled={pending} style={{ width: "100%" }}>
          {pending ? "Сохраняем…" : "Сохранить пароль"}
        </button>
      </form>
      <p className="muted" style={{ marginBottom: 0 }}>
        После смены пароля вы выйдете на всех других устройствах.
      </p>
    </div>
  );
}
