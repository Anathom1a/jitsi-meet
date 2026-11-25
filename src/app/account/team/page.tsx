import Link from "next/link";
import { redirect } from "next/navigation";

import {
  deleteTeamAction,
  leaveTeamAction,
  removeMemberAction,
  renameTeamAction,
  revokeInviteAction,
} from "../../actions";
import { CreateTeamForm, InviteForm } from "../../ui/TeamForms";

import { getAccount, TEAM_PLANS } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getTeamForUser, INVITE_TTL_DAYS, TEAM_SEATS } from "@/lib/teams";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Команда — Чусофт встреча" };

function formatDate(date: Date): string {
  return date.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long" });
}

export default async function TeamPage() {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const [ team, account ] = await Promise.all([ getTeamForUser(db, user.id), getAccount(db, getConfig(), user.id) ]);
  const isOwner = team?.ownerUserId === user.id;
  const used = team ? team.members.length + team.invites.length : 0;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Команда</h1>

      {!team ? (
        <section className="card" style={{ maxWidth: 720 }}>
          <p style={{ marginTop: 0 }}>
            Одна подписка «Бизнес» на {TEAM_SEATS} человек, включая вас: сотрудники проводят встречи с возможностями
            тарифа без собственной оплаты. Приглашение приходит на почту.
          </p>
          {!account.viaTeam && TEAM_PLANS.includes(account.planId) ? (
            <CreateTeamForm />
          ) : (
            <Link href="/account" className="btn">
              Подключить «Бизнес»
            </Link>
          )}
        </section>
      ) : isOwner ? (
        <>
          <section className="card" style={{ marginBottom: 20 }}>
            <form action={renameTeamAction} className="row">
              <input type="text" name="name" defaultValue={team.name} maxLength={80} required />
              <button type="submit" className="btn btn-secondary">
                Переименовать
              </button>
            </form>
            <p className="muted">
              Занято мест: {used} из {TEAM_SEATS} (с ожидающими приглашениями).
              {account.planId !== "business"
                ? " Тариф «Бизнес» не активен — участники сейчас на своих тарифах."
                : " Участники пользуются вашим тарифом «Бизнес»."}
            </p>
            <InviteForm disabled={used >= TEAM_SEATS} />
            <p className="muted" style={{ fontSize: 14, marginBottom: 0 }}>
              Приглашение действует {INVITE_TTL_DAYS} дней. Сотрудник принимает его, войдя или зарегистрировавшись с
              этим адресом.
            </p>
          </section>

          <section className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>Участники</h2>
            <table>
              <tbody>
                {team.members.map(m => (
                  <tr key={m.userId}>
                    <td>
                      {m.name}
                      {m.role === "owner" ? <span className="badge" style={{ marginLeft: 8 }}>владелец</span> : null}
                    </td>
                    <td className="muted">{m.email}</td>
                    <td className="muted">с {formatDate(m.joinedAt)}</td>
                    <td>
                      {m.role === "member" ? (
                        <form action={removeMemberAction}>
                          <input type="hidden" name="id" value={m.userId} />
                          <button type="submit" className="btn-link">
                            Исключить
                          </button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {team.invites.map(i => (
                  <tr key={i.id}>
                    <td className="muted">Приглашение отправлено</td>
                    <td className="muted">{i.email}</td>
                    <td className="muted">до {formatDate(i.expiresAt)}</td>
                    <td>
                      <form action={revokeInviteAction}>
                        <input type="hidden" name="id" value={i.id} />
                        <button type="submit" className="btn-link">
                          Отозвать
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <form action={deleteTeamAction}>
            <button type="submit" className="btn-link">
              Удалить команду (участники вернутся на свои тарифы)
            </button>
          </form>
        </>
      ) : (
        <section className="card" style={{ maxWidth: 720 }}>
          <p style={{ marginTop: 0 }}>
            Вы в команде <b>«{team.name}»</b>. Владелец: {team.members.find(m => m.role === "owner")?.name}.
          </p>
          <p>
            {account.viaTeam
              ? "Вы пользуетесь тарифом «Бизнес» команды."
              : `Сейчас действует ваш собственный тариф «${account.plan.name}».`}
          </p>
          <p className="muted">Участников: {team.members.length}.</p>
          <form action={leaveTeamAction}>
            <button type="submit" className="btn btn-secondary">
              Выйти из команды
            </button>
          </form>
        </section>
      )}
    </>
  );
}
