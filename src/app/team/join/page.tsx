import type { Metadata } from "next";
import Link from "next/link";

import { acceptInviteAction } from "../../actions";

import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { getInvite } from "@/lib/teams";

export const metadata: Metadata = {
  title: "Приглашение в команду — Чусофт встреча",
  referrer: "no-referrer",
  robots: { index: false },
};

const ERRORS: Record<string, string> = {
  wrong_email: "Приглашение отправлено на другой email. Выйдите и войдите в аккаунт с этим адресом.",
  already_in_team: "Вы уже состоите в команде. Выйдите из неё в разделе «Команда», чтобы принять приглашение.",
  invalid_invite: "Приглашение устарело, отозвано или уже принято.",
};

export default async function JoinTeamPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const invite = token ? await getInvite(await getDb(), token) : null;
  const user = await getCurrentUser();
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;

  if (!invite) {
    return (
      <div className="card auth">
        <h1>Приглашение не работает</h1>
        <div className="alert">{ERRORS.invalid_invite} Попросите владельца команды отправить новое.</div>
        <Link href="/" className="btn btn-secondary">
          На главную
        </Link>
      </div>
    );
  }

  return (
    <div className="card auth">
      <h1>Приглашение в команду</h1>
      <p>
        {invite.ownerName} приглашает вас в команду <b>«{invite.teamName}»</b>. Участники проводят встречи на тарифе
        «Бизнес» без собственной оплаты.
      </p>
      <p className="muted">Приглашение для {invite.email}.</p>
      {error ? <div className="alert">{error}</div> : null}
      {user ? (
        <form action={acceptInviteAction}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" className="btn" style={{ width: "100%" }}>
            Присоединиться как {user.email}
          </button>
        </form>
      ) : (
        <div className="row">
          <Link href={`/login?team=${encodeURIComponent(token)}`} className="btn">
            Войти
          </Link>
          <Link href={`/register?team=${encodeURIComponent(token)}`} className="btn btn-secondary">
            Зарегистрироваться
          </Link>
        </div>
      )}
    </div>
  );
}
