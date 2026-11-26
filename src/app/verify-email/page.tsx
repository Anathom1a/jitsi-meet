import type { Metadata } from "next";
import Link from "next/link";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { verifyEmail } from "@/lib/emailVerification";
import { getCurrentUser } from "@/lib/session";
import { joinTeamByDomain } from "@/lib/teamDomains";

export const metadata: Metadata = {
  title: "Подтверждение email — Чусофт встреча",
  referrer: "no-referrer",
  robots: { index: false },
};

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" && params.token.length <= 200 ? params.token : "";
  const result = token ? await verifyEmail(await getDb(), token) : "invalid";
  const user = await getCurrentUser();
  // Почта на подтверждённом домене компании: сотрудник сразу попадает в её команду.
  const joinedTeam = result === "verified" && user?.emailVerified ? await joinTeamByDomain(await getDb(), getConfig(), user) : null;
  const next = user ? { href: "/account", label: "В кабинет" } : { href: "/login", label: "Войти" };

  return (
    <div className="card auth">
      {result === "invalid" ? (
        <>
          <h1>Ссылка не работает</h1>
          <div className="alert">
            Ссылка устарела или заменена новой. Отправьте письмо ещё раз из кабинета — ссылка действует 24 часа.
          </div>
        </>
      ) : (
        <>
          <h1>Email подтверждён</h1>
          <div className="alert ok">
            {result === "verified"
              ? "Спасибо! Теперь можно подключать платные тарифы — чеки придут на этот адрес."
              : "Этот адрес уже подтверждён."}
            {joinedTeam ? " Вы добавлены в команду своей компании и пользуетесь её тарифом «Бизнес»." : null}
          </div>
        </>
      )}
      <Link href={next.href} className="btn">
        {next.label}
      </Link>
    </div>
  );
}
