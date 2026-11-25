"use client";

import { useActionState } from "react";

import { createTeamAction, type FormState, inviteMemberAction } from "../actions";

export function CreateTeamForm() {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(createTeamAction, undefined);

  return (
    <form action={action} className="row" noValidate>
      {state?.error ? <div className="alert" style={{ width: "100%" }}>{state.error}</div> : null}
      <input type="text" name="name" placeholder="Название, например «Отдел продаж»" maxLength={80} required />
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Создаём…" : "Создать команду"}
      </button>
    </form>
  );
}

export function InviteForm({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(inviteMemberAction, undefined);

  return (
    <>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <form action={action} className="row" noValidate>
        <input type="text" name="email" placeholder="email сотрудника" maxLength={200} required disabled={disabled} />
        <button type="submit" className="btn" disabled={pending || disabled}>
          {pending ? "Отправляем…" : "Пригласить"}
        </button>
      </form>
    </>
  );
}
