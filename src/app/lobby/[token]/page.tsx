import type { Metadata } from "next";
import Link from "next/link";

import { approveKnockAction } from "../../actions";

import { getDb } from "@/lib/db";
import { getKnock } from "@/lib/lobby";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Гость ждёт — Чусофт встреча", referrer: "no-referrer", robots: { index: false } };

const RESULTS: Record<string, { ok: boolean; text: string }> = {
  approved: { ok: true, text: "Гость впущен — он войдёт во встречу через несколько секунд." },
  gone: { ok: false, text: "Гость уже ушёл из зала ожидания или его впустили во встрече." },
  forbidden: { ok: false, text: "Это не ваша комната: войдите в кабинет под аккаунтом владельца." },
  unavailable: { ok: false, text: "Не удалось связаться с сервером встреч. Впустите гостя во встрече." },
};

/** Кнопка «Пустить» из уведомления в мессенджере. Впуск — кнопкой (POST), чтобы превью ссылки ничего не делало. */
export default async function LobbyKnockPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const result = (await searchParams).result;
  const notice = typeof result === "string" ? RESULTS[result] : undefined;
  const user = await getCurrentUser();
  const knock = await getKnock(await getDb(), token);

  return (
    <div className="card auth">
      <h1>Гость ждёт</h1>
      {notice ? <div className={notice.ok ? "alert ok" : "alert"}>{notice.text}</div> : null}
      {!knock ? (
        <p className="muted">Ссылка устарела: кнопка работает 30 минут.</p>
      ) : !user ? (
        <>
          <p>
            <b>{knock.name}</b> ждёт в зале ожидания комнаты «{knock.room}».
          </p>
          <p className="muted">Войдите в кабинет, чтобы впустить гостя, и откройте эту ссылку снова.</p>
          <Link href="/login" className="btn">Войти</Link>
        </>
      ) : knock.ownerUserId !== user.id ? (
        <p className="muted">{RESULTS.forbidden.text}</p>
      ) : notice?.ok || knock.approvedAt ? (
        <a href={`/meet/${knock.room}`} className="btn btn-secondary">Войти во встречу</a>
      ) : (
        <>
          <p>
            <b>{knock.name}</b> ждёт в зале ожидания комнаты «{knock.room}».
          </p>
          <div className="row" style={{ gap: 12 }}>
            <form action={approveKnockAction}>
              <input type="hidden" name="token" value={token} />
              <button type="submit" className="btn">Пустить</button>
            </form>
            <a href={`/meet/${knock.room}`} className="btn btn-secondary">Войти во встречу</a>
          </div>
        </>
      )}
    </div>
  );
}
