import Link from "next/link";
import { redirect } from "next/navigation";

import {
  deleteTeamAction,
  leaveTeamAction,
  removeMemberAction,
  renameTeamAction,
  removeTeamDomainAction,
  revokeInviteAction,
  setDomainAutoJoinAction,
  verifyTeamDomainAction,
} from "../../actions";
import { CreateTeamForm, DomainForm, InviteForm } from "../../ui/TeamForms";

import { getAccount, TEAM_PLANS } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { DOMAIN_TXT_PREFIX, listTeamDomains } from "@/lib/teamDomains";
import { getTeamForUser, INVITE_TTL_DAYS, TEAM_SEATS } from "@/lib/teams";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Команда — Чусофт встреча" };

function formatDate(date: Date): string {
  return date.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long" });
}

const DOMAIN_NOTICES: Record<string, { ok: boolean; text: string }> = {
  verified: { ok: true, text: "Домен подтверждён: сотрудники с почтой на нём войдут в команду сами." },
  pending: {
    ok: false,
    text: "Запись TXT пока не видна. Обновление DNS занимает до нескольких часов — проверьте позже.",
  },
  error: { ok: false, text: "Не удалось проверить домен." },
};

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const [ team, account ] = await Promise.all([ getTeamForUser(db, user.id), getAccount(db, getConfig(), user.id) ]);
  const isOwner = team?.ownerUserId === user.id;
  const used = team ? team.members.length + team.invites.length : 0;
  const domains = isOwner ? await listTeamDomains(db, user.id) : [];
  const params = await searchParams;
  const domainNotice = typeof params.domain === "string" ? DOMAIN_NOTICES[params.domain] : undefined;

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

          <section className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>Вход по корпоративной почте</h2>
            <p className="muted">
              Подтвердите домен компании — и сотрудники с почтой на нём будут попадать в команду сами, без приглашения:
              достаточно войти или зарегистрироваться и подтвердить адрес. Места в команде при этом те же.
            </p>
            {domainNotice ? <div className={domainNotice.ok ? "alert ok" : "alert"}>{domainNotice.text}</div> : null}
            {domains.length ? (
              <table style={{ marginBottom: 16 }}>
                <tbody>
                  {domains.map(d => (
                    <tr key={d.domain}>
                      <td>
                        <b>{d.domain}</b>
                        {d.verifiedAt ? (
                          <span className="badge" style={{ marginLeft: 8 }}>подтверждён</span>
                        ) : (
                          <div className="muted" style={{ fontSize: 14 }}>
                            Добавьте в DNS домена запись TXT: <code>{DOMAIN_TXT_PREFIX}{d.verifyToken}</code>
                          </div>
                        )}
                      </td>
                      <td>
                        {d.verifiedAt ? (
                          <form action={setDomainAutoJoinAction}>
                            <input type="hidden" name="domain" value={d.domain} />
                            <input type="hidden" name="autoJoin" value={d.autoJoin ? "false" : "true"} />
                            <button type="submit" className="btn-link">
                              {d.autoJoin ? "Вход включён — выключить" : "Вход выключен — включить"}
                            </button>
                          </form>
                        ) : (
                          <form action={verifyTeamDomainAction}>
                            <input type="hidden" name="domain" value={d.domain} />
                            <button type="submit" className="btn btn-secondary">Проверить</button>
                          </form>
                        )}
                      </td>
                      <td>
                        <form action={removeTeamDomainAction}>
                          <input type="hidden" name="domain" value={d.domain} />
                          <button type="submit" className="btn-link">Удалить</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <DomainForm />
          </section>

          <section className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>Журнал действий</h2>
            <p className="muted" style={{ marginBottom: 0 }}>
              Кто и когда менял команду, домены, брендинг, ключи API и подписку.{" "}
              <Link href="/account/audit">Открыть журнал</Link>
            </p>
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
