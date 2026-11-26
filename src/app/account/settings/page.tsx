import Link from "next/link";
import { redirect } from "next/navigation";

import { resendVerification, saveMeetingSettingsAction } from "../../actions";
import { ChangeEmailForm } from "../../ui/ChangeEmailForm";
import { ChangePasswordForm } from "../../ui/ChangePasswordForm";
import { DeleteAccountForm } from "../../ui/DeleteAccountForm";

import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getPendingEmailChange } from "@/lib/emailChange";
import { getMeetingSettings } from "@/lib/meetingSummary";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Настройки — Чусофт встреча" };

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const pending = await getPendingEmailChange(db, user.id);
  const { plan, planId } = await getAccount(db, getConfig(), user.id);
  const meetingSettings = await getMeetingSettings(db, user.id);
  const notice = (await searchParams).notice;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Настройки</h1>

      <section className="card" style={{ maxWidth: 560 }}>
        <h2 style={{ marginTop: 0 }}>Email</h2>
        <p>
          Сейчас: <b>{user.email}</b>{" "}
          {user.emailVerified ? <span className="badge">Подтверждён</span> : <span className="badge warn">Не подтверждён</span>}
        </p>
        {!user.emailVerified ? (
          <form action={resendVerification} style={{ marginBottom: 16 }}>
            <button type="submit" className="btn btn-secondary">
              Отправить письмо для подтверждения
            </button>
          </form>
        ) : null}
        {pending ? (
          <p className="muted">
            Ждём подтверждения нового адреса <b>{pending}</b>. Откройте ссылку из письма или запросите смену заново.
          </p>
        ) : null}
        <p className="muted">
          На новый адрес придёт ссылка для подтверждения, на текущий — уведомление. Чеки и письма будут приходить на новый
          адрес.
        </p>
        <ChangeEmailForm />
      </section>

      <section className="card" id="meetings" style={{ maxWidth: 560, marginTop: 20 }}>
        <h2 style={{ marginTop: 0 }}>Встречи</h2>
        {notice === "meetings" ? <div className="alert ok">Сохранено. Действует для новых входов во встречу.</div> : null}
        <form action={saveMeetingSettingsAction}>
          <label className="row" style={{ gap: 8, alignItems: "flex-start", marginBottom: 12 }}>
            <input type="checkbox" name="meetingSummary" defaultChecked={meetingSettings.meetingSummary} />
            <span>
              Присылать итоги встречи на почту
              <span className="muted" style={{ display: "block", fontSize: 14 }}>
                Длительность, кто был и сколько, чат — после каждой встречи, где вы организатор.
              </span>
            </span>
          </label>
          <label className="row" style={{ gap: 8, alignItems: "flex-start", marginBottom: 12 }}>
            <input type="checkbox" name="saveChat" defaultChecked={meetingSettings.saveChat} />
            <span>
              Сохранять общий чат встреч
              <span className="muted" style={{ display: "block", fontSize: 14 }}>
                Участники увидят в чате, что история сохраняется. Личные сообщения не сохраняются. Чат хранится год
                в статистике встреч и уходит в карточку CRM, если встреча создана из неё.
              </span>
            </span>
          </label>
          <button type="submit" className="btn btn-secondary">Сохранить</button>
        </form>
      </section>

      <section className="card" style={{ maxWidth: 560, marginTop: 20 }}>
        <h2 style={{ marginTop: 0 }}>Пароль</h2>
        <p className="muted">
          От 8 символов, хотя бы одна буква и одна цифра. После смены вы выйдете на всех других устройствах, на email
          придёт уведомление.
        </p>
        <ChangePasswordForm />
      </section>

      <section className="card danger-zone" style={{ maxWidth: 560, marginTop: 20 }}>
        <h2 style={{ marginTop: 0 }}>Удаление аккаунта</h2>
        <p className="muted">
          Мы сотрём email, имя и пароль, отключим автопродление и удалим сохранённую карту. Записи о платежах останутся
          без ваших данных — их нужно хранить для бухгалтерии. Этот email можно будет зарегистрировать заново.
        </p>
        {planId !== "free" ? (
          <p>
            <span className="badge warn">У вас тариф «{plan.name}»</span> Оплаченный период закончится сразу. Если
            хотите вернуть деньги за неиспользованные дни, напишите в поддержку до удаления аккаунта.
          </p>
        ) : null}
        <DeleteAccountForm hasPaidPlan={planId !== "free"} />
      </section>
    </>
  );
}
