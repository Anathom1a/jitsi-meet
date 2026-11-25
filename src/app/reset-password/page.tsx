import type { Metadata } from "next";
import Link from "next/link";

import { ResetPasswordForm } from "../ui/PasswordResetForms";

import { getDb } from "@/lib/db";
import { isResetTokenValid } from "@/lib/passwordReset";

export const metadata: Metadata = {
  title: "Новый пароль — Чусофт встреча",
  // Токен в адресе не должен уходить сторонним сайтам в заголовке Referer.
  referrer: "no-referrer",
  robots: { index: false },
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const valid = token.length > 0 && token.length <= 200 && (await isResetTokenValid(await getDb(), token));

  if (!valid) {
    return (
      <div className="card auth">
        <h1>Ссылка не работает</h1>
        <div className="alert">Ссылка устарела или уже использована. Ссылки действуют 60 минут и срабатывают один раз.</div>
        <Link href="/forgot-password" className="btn">
          Запросить новую ссылку
        </Link>
      </div>
    );
  }

  return <ResetPasswordForm token={token} />;
}
