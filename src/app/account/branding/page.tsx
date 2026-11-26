import Link from "next/link";
import { redirect } from "next/navigation";

import { removeBrandingImageAction, resetBrandingAction } from "../../actions";
import { BrandingForm } from "../../ui/BrandingForm";

import { getAccount } from "@/lib/billing";
import { DEFAULT_ACCENT, DEFAULT_BACKGROUND, defaultBranding, getBranding, imageUrl } from "@/lib/branding";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Брендинг — Чусофт встреча" };

export default async function BrandingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const config = getConfig();
  const [ account, branding ] = await Promise.all([ getAccount(db, config, user.id), getBranding(db, user.id) ]);
  const params = await searchParams;
  const allowed = account.plan.features.branding && !account.viaTeam;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Брендинг компании</h1>
      <p className="muted">
        Логотип, фон, цвета и виртуальный фон камеры во встречах вашей компании: в постоянной комнате, вебинарах, встречах из кабинета и на
        сайте через встраивание{account.team?.role === "owner" ? ", а также у всех участников команды" : ""}.
      </p>
      {params.notice === "reset" ? <div className="alert ok">Брендинг сброшен — встречи снова в стиле Чусофт встречи.</div> : null}

      {account.viaTeam ? (
        <section className="card">
          <p style={{ marginTop: 0 }}>
            Вы в команде «{account.team?.name}»: во встречах действует брендинг, который настроил владелец команды.
          </p>
        </section>
      ) : !allowed ? (
        <section className="card">
          <p style={{ marginTop: 0 }} className="muted">Брендинг доступен на тарифе «Бизнес».</p>
          <Link href="/account" className="btn">
            Подключить «Бизнес»
          </Link>
        </section>
      ) : (
        <>
          <BrandingForm
            accentColor={branding?.accentColor ?? DEFAULT_ACCENT}
            backgroundColor={branding?.backgroundColor ?? DEFAULT_BACKGROUND}
            logoClickUrl={branding?.logoClickUrl ?? ""}
            logoUrl={branding?.logoType ? imageUrl(config, branding, "logo") : defaultBranding(config).logoImageUrl}
            backgroundUrl={branding?.backgroundType ? imageUrl(config, branding, "background") : null}
            virtualBackgroundUrl={branding?.virtualBackgroundType ? imageUrl(config, branding, "virtual") : null}
            virtualBackgroundDefault={branding?.virtualBackgroundDefault ?? true}
          />
          {branding ? (
            <section className="row" style={{ marginTop: 20, gap: 16 }}>
              {branding.logoType ? (
                <form action={removeBrandingImageAction}>
                  <input type="hidden" name="kind" value="logo" />
                  <button type="submit" className="btn-link">Убрать логотип</button>
                </form>
              ) : null}
              {branding.backgroundType ? (
                <form action={removeBrandingImageAction}>
                  <input type="hidden" name="kind" value="background" />
                  <button type="submit" className="btn-link">Убрать фон</button>
                </form>
              ) : null}
              {branding.virtualBackgroundType ? (
                <form action={removeBrandingImageAction}>
                  <input type="hidden" name="kind" value="virtual" />
                  <button type="submit" className="btn-link">Убрать виртуальный фон</button>
                </form>
              ) : null}
              <form action={resetBrandingAction}>
                <button type="submit" className="btn-link">Сбросить всё</button>
              </form>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
