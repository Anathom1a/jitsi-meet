"use client";

import { useActionState } from "react";

import { type ApiKeyFormState, createApiKeyAction } from "../actions";

export function ApiKeyForm() {
  const [state, action, pending] = useActionState<ApiKeyFormState | undefined, FormData>(
    createApiKeyAction,
    undefined,
  );

  return (
    <>
      {state?.key ? (
        <div className="alert ok">
          <p style={{ marginTop: 0 }}>
            Ключ создан. Скопируйте его сейчас — больше он показан не будет. Храните ключ на своём сервере и не
            вставляйте в код страницы.
          </p>
          <code style={{ wordBreak: "break-all", userSelect: "all" }}>{state.key}</code>
        </div>
      ) : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <form action={action} className="row" noValidate>
        <input type="text" name="name" placeholder="Название, например «Сайт школы»" maxLength={60} required />
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Создаём…" : "Создать ключ"}
        </button>
      </form>
      {state?.fieldErrors?.name ? <span className="error">{state.fieldErrors.name[0]}</span> : null}
    </>
  );
}
