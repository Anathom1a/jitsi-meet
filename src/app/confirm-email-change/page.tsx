import type { Metadata } from "next";
import Link from "next/link";

import { getDb } from "@/lib/db";
import { confirmEmailChange } from "@/lib/emailChange";
import { tryGetMailer } from "@/lib/mailer";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Смена email — Чусофт встреча",
  referrer: "no-referrer",
  robots: { index: false },
};

export default async function ConfirmEmailChangePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" && params.token.length <= 200 ? params.token : "";
  const result = token ? await confirmEmailChange(await getDb(), tryGetMailer(), token) : { status: "invalid" as const };
  const user = await getCurrentUser();
  const next = user ? { href: "/account/settings", label: "В настройки" } : { href: "/login", label: "Войти" };

  return (
    <div className="card auth">
      {result.status === "changed" ? (
        <>
          <h1>Email изменён</h1>
          <div className="alert ok">Теперь ваш email — {result.email}. Входите с ним, туда же будут приходить чеки.</div>
        </>
      ) : result.status === "taken" ? (
        <>
          <h1>Адрес уже занят</h1>
          <div className="alert">Пока вы подтверждали, этот email зарегистрировали в другом аккаунте. Email не изменён.</div>
        </>
      ) : (
        <>
          <h1>Ссылка не работает</h1>
          <div className="alert">Ссылка устарела, уже использована или заменена новым запросом.</div>
        </>
      )}
      <Link href={next.href} className="btn">
        {next.label}
      </Link>
    </div>
  );
}
