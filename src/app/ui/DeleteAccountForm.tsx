"use client";

import { useActionState } from "react";

import { deleteAccountAction, type FormState } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function DeleteAccountForm({ hasPaidPlan }: { hasPaidPlan: boolean }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(deleteAccountAction, undefined);
  const errors = state?.fieldErrors ?? {};

  return (
    <form action={action} noValidate>
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="delete-password">Пароль</label>
        <input id="delete-password" name="password" type="password" autoComplete="current-password" required />
        <FieldError errors={errors.password} />
      </div>
      <label className="check">
        <input type="checkbox" name="confirm" />
        <span>
          Понимаю, что аккаунт и данные будут удалены без возможности восстановления
          {hasPaidPlan ? ", а платный тариф отключится сразу" : ""}.
        </span>
      </label>
      <FieldError errors={errors.confirm} />
      <button type="submit" className="btn btn-danger" disabled={pending} style={{ marginTop: 8 }}>
        {pending ? "Удаляем…" : "Удалить аккаунт"}
      </button>
    </form>
  );
}
