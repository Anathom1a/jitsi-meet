"use client";

import Link from "next/link";
import { useActionState } from "react";

import { type FormState, login, register } from "../actions";

function FieldError({ errors }: { errors?: string[] }) {
  return errors?.length ? <span className="error">{errors[0]}</span> : null;
}

export function AuthForm({
  mode,
  room,
  team,
  consentUrl,
  privacyUrl,
}: {
  mode: "login" | "register";
  room?: string;
  /** Токен приглашения в команду — после входа ведём к его принятию. */
  team?: string;
  consentUrl: string;
  privacyUrl: string;
}) {
  const [state, action, pending] = useActionState<FormState | undefined, FormData>(
    mode === "login" ? login : register,
    undefined,
  );
  const errors = state?.fieldErrors ?? {};
  const roomQuery = room
    ? `?room=${encodeURIComponent(room)}`
    : team
      ? `?team=${encodeURIComponent(team)}`
      : "";

  return (
    <div className="card auth">
      <h1>{mode === "login" ? "Вход" : "Регистрация"}</h1>
      {room ? <p className="muted">Войдите, чтобы начать встречу «{room}» как организатор.</p> : null}
      {state?.error ? <div className="alert">{state.error}</div> : null}
      <form action={action} noValidate>
        {room ? <input type="hidden" name="room" value={room} /> : null}
        {team ? <input type="hidden" name="team" value={team} /> : null}
        {mode === "register" ? (
          <div className="field">
            <label htmlFor="name">Имя</label>
            <input id="name" name="name" type="text" autoComplete="name" required />
            <FieldError errors={errors.name} />
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
          <FieldError errors={errors.email} />
        </div>
        <div className="field">
          <label htmlFor="password">Пароль</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            required
          />
          <FieldError errors={errors.password} />
          {mode === "login" ? (
            <Link href="/forgot-password" style={{ fontSize: 14 }}>
              Забыли пароль?
            </Link>
          ) : null}
        </div>
        {mode === "register" ? (
          <>
            <label className="check">
              <input type="checkbox" name="consent" />
              <span>
                Даю{" "}
                <a href={consentUrl} target="_blank" rel="noreferrer">
                  согласие на обработку персональных данных
                </a>{" "}
                в соответствии с{" "}
                <a href={privacyUrl} target="_blank" rel="noreferrer">
                  политикой конфиденциальности
                </a>
              </span>
            </label>
            <FieldError errors={errors.consent} />
          </>
        ) : null}
        <button type="submit" className="btn" disabled={pending} style={{ width: "100%", marginTop: 8 }}>
          {pending ? "Подождите…" : mode === "login" ? "Войти" : "Зарегистрироваться"}
        </button>
      </form>
      <p className="muted" style={{ marginBottom: 0 }}>
        {mode === "login" ? (
          <>
            Нет аккаунта? <Link href={`/register${roomQuery}`}>Зарегистрируйтесь</Link>
          </>
        ) : (
          <>
            Уже есть аккаунт? <Link href={`/login${roomQuery}`}>Войдите</Link>
          </>
        )}
      </p>
    </div>
  );
}
