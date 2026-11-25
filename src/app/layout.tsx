import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { logout } from "./actions";
import "./globals.css";

import { getConfig } from "@/lib/config";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Чусофт встреча — кабинет",
  description: "Видеовстречи в браузере без установки. Тарифы и личный кабинет Чусофт встречи.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  const config = getConfig();

  return (
    <html lang="ru">
      <body>
        <header className="header">
          <div className="container">
            <Link href="/" className="logo">
              <span className="logo-mark">Ч</span>
              Чусофт встреча
            </Link>
            <nav className="nav">
              <Link href="/#plans">Тарифы</Link>
              {user ? (
                <>
                  <Link href="/account">Кабинет</Link>
                  <Link href="/account/settings">Настройки</Link>
                  <form action={logout}>
                    <button type="submit" className="btn-link">
                      Выйти
                    </button>
                  </form>
                </>
              ) : (
                <>
                  <Link href="/login">Войти</Link>
                  <Link href="/register" className="btn">
                    Регистрация
                  </Link>
                </>
              )}
            </nav>
          </div>
        </header>
        <main>
          <div className="container">{children}</div>
        </main>
        <footer className="footer">
          <div className="container">
            <span>© Чусофт</span>
            <span>
              <a href={config.termsUrl}>Оферта</a> · <a href={config.privacyUrl}>Политика конфиденциальности</a>
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
}
