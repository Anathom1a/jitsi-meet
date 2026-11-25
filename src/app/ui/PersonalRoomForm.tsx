"use client";

import { useActionState } from "react";

import { type FormState, savePersonalRoom } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function PersonalRoomForm({
  meetHost,
  room,
}: {
  meetHost: string;
  room: { name: string; lobby: boolean; password: string | null } | null;
}) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(savePersonalRoom, undefined);

  return (
    <form action={action} noValidate>
      {state?.done ? <div className="alert ok">{state.done}</div> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <div className="field">
        <label htmlFor="room-name">Адрес комнаты</label>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <span className="muted">{meetHost}/</span>
          <input
            id="room-name"
            name="name"
            type="text"
            defaultValue={room?.name ?? ""}
            placeholder="ivanov"
            maxLength={32}
            autoComplete="off"
            required
          />
        </div>
        <FieldError errors={state?.fieldErrors?.name} />
      </div>
      <label className="check">
        <input type="checkbox" name="lobby" defaultChecked={room?.lobby ?? true} />
        <span>Зал ожидания: гости ждут, пока вы их впустите</span>
      </label>
      <div className="field">
        <label htmlFor="room-password">Пароль комнаты (необязательно)</label>
        <input
          id="room-password"
          name="password"
          type="text"
          defaultValue={room?.password ?? ""}
          maxLength={32}
          autoComplete="off"
        />
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Сохраняем…" : room ? "Сохранить" : "Закрепить адрес"}
      </button>
    </form>
  );
}
