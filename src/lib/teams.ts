import { randomBytes } from "node:crypto";

import { getAccount, TEAM_PLANS } from "./billing";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { hashToken, markEmailVerified, normalizeEmail, type User } from "./users";

/**
 * Командные аккаунты. Владелец с тарифом «Бизнес» создаёт команду и приглашает сотрудников
 * по email; участники пользуются тарифом владельца, пока он действует (см. getAccount).
 * Мест в команде — TEAM_SEATS, включая владельца и ожидающие приглашения.
 */
export const TEAM_SEATS = 10;
export const INVITE_TTL_DAYS = 7;

export interface TeamMember {
  userId: string;
  name: string;
  email: string;
  role: "owner" | "member";
  joinedAt: Date;
}

export interface TeamInvite {
  id: string;
  email: string;
  expiresAt: Date;
}

export interface Team {
  id: string;
  name: string;
  ownerUserId: string;
  members: TeamMember[];
  invites: TeamInvite[];
}

export type TeamError =
  | "plan_required"
  | "already_in_team"
  | "not_owner"
  | "seats"
  | "already_member"
  | "invalid_invite"
  | "wrong_email"
  | "name"
  | "email";

async function membershipOf(db: Db, userId: string): Promise<{ teamId: string; role: "owner" | "member" } | null> {
  const rows = await db.query<{ teamId: string; role: "owner" | "member" }>(
    `SELECT team_id::text AS "teamId", role FROM team_members WHERE user_id = $1`,
    [userId],
  );

  return rows[0] ?? null;
}

export async function seatsUsed(db: Db, teamId: string, now: Date): Promise<number> {
  const rows = await db.query<{ count: string }>(
    `SELECT ((SELECT count(*) FROM team_members WHERE team_id = $1)
           + (SELECT count(*) FROM team_invites
               WHERE team_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2))::text AS count`,
    [teamId, now],
  );

  return Number(rows[0]?.count ?? 0);
}

export async function getTeamForUser(db: Db, userId: string, now = new Date()): Promise<Team | null> {
  const membership = await membershipOf(db, userId);

  if (!membership) {
    return null;
  }
  const teams = await db.query<{ id: string; name: string; ownerUserId: string }>(
    `SELECT id::text AS id, name, owner_user_id::text AS "ownerUserId" FROM teams WHERE id = $1`,
    [membership.teamId],
  );
  const members = await db.query<TeamMember>(
    `SELECT m.user_id::text AS "userId", u.name, u.email, m.role, m.joined_at AS "joinedAt"
       FROM team_members m JOIN users u ON u.id = m.user_id
      WHERE m.team_id = $1 ORDER BY (m.role = 'owner') DESC, m.joined_at`,
    [membership.teamId],
  );
  const invites = membership.role === "owner"
    ? await db.query<TeamInvite>(
        `SELECT token_hash AS id, email, expires_at AS "expiresAt" FROM team_invites
          WHERE team_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2
          ORDER BY created_at`,
        [membership.teamId, now],
      )
    : [];

  return { ...teams[0], members, invites };
}

export async function createTeam(
  db: Db,
  config: AppConfig,
  owner: User,
  nameInput: string,
): Promise<{ teamId: string } | { error: TeamError }> {
  const name = nameInput.trim().slice(0, 80);

  if (!name) {
    return { error: "name" };
  }
  if (await membershipOf(db, owner.id)) {
    return { error: "already_in_team" };
  }
  const account = await getAccount(db, config, owner.id);

  if (account.viaTeam || !TEAM_PLANS.includes(account.planId)) {
    return { error: "plan_required" };
  }
  const rows = await db.query<{ id: string }>(
    "INSERT INTO teams (owner_user_id, name) VALUES ($1, $2) RETURNING id::text AS id",
    [owner.id, name],
  );

  await db.query("INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'owner')", [rows[0].id, owner.id]);

  return { teamId: rows[0].id };
}

async function ownedTeam(db: Db, ownerId: string): Promise<{ id: string; name: string } | null> {
  const rows = await db.query<{ id: string; name: string }>(
    "SELECT id::text AS id, name FROM teams WHERE owner_user_id = $1",
    [ownerId],
  );

  return rows[0] ?? null;
}

export async function renameTeam(db: Db, owner: User, nameInput: string): Promise<boolean> {
  const name = nameInput.trim().slice(0, 80);
  const team = await ownedTeam(db, owner.id);

  if (!team || !name) {
    return false;
  }
  await db.query("UPDATE teams SET name = $2 WHERE id = $1", [team.id, name]);

  return true;
}

/** Приглашает сотрудника: письмо со ссылкой /team/join?token=…, срок INVITE_TTL_DAYS. */
export async function inviteMember(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  owner: User,
  emailInput: string,
  now = new Date(),
): Promise<{ invited: true } | { error: TeamError }> {
  const email = normalizeEmail(emailInput);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "email" };
  }
  const team = await ownedTeam(db, owner.id);

  if (!team) {
    return { error: "not_owner" };
  }
  const member = await db.query(
    `SELECT 1 FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND u.email = $2`,
    [team.id, email],
  );

  if (member.length) {
    return { error: "already_member" };
  }
  // Повторное приглашение того же адреса заменяет прежнее и не занимает лишнее место.
  await db.query(
    "UPDATE team_invites SET revoked_at = $3 WHERE team_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL",
    [team.id, email, now],
  );
  if (await seatsUsed(db, team.id, now) >= TEAM_SEATS) {
    return { error: "seats" };
  }
  const token = randomBytes(24).toString("base64url");

  await db.query(
    "INSERT INTO team_invites (token_hash, team_id, email, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)",
    [hashToken(token), team.id, email, new Date(now.getTime() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000), now],
  );

  if (mailer) {
    const link = `${config.appUrl}/team/join?token=${token}`;

    try {
      await mailer.send({
        to: email,
        subject: `${owner.name} приглашает вас в команду «${team.name}» — Чусофт встреча`,
        text:
          `Здравствуйте!\n\n${owner.name} приглашает вас в команду «${team.name}» в Чусофт встрече. ` +
          `Участники команды проводят встречи на тарифе «Бизнес» без собственной оплаты.\n\n` +
          `Принять приглашение: ${link}\n\nСсылка действует ${INVITE_TTL_DAYS} дней. ` +
          `Войдите или зарегистрируйтесь с адресом ${email}.\n\n— Чусофт встреча`,
        html:
          `<p>${escapeHtml(owner.name)} приглашает вас в команду «${escapeHtml(team.name)}» в Чусофт встрече. ` +
          "Участники команды проводят встречи на тарифе «Бизнес» без собственной оплаты.</p>" +
          `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
          'border-radius:8px;text-decoration:none">Принять приглашение</a></p>' +
          `<p style="color:#5b6475">Ссылка действует ${INVITE_TTL_DAYS} дней. Войдите или зарегистрируйтесь с адресом ` +
          `${escapeHtml(email)}.</p>`,
      });
    } catch (error) {
      console.error("team invite email failed", error);
    }
  }

  return { invited: true };
}

export interface InviteInfo {
  teamName: string;
  ownerName: string;
  email: string;
}

const INVITE_RE = /^[A-Za-z0-9_-]{32}$/;

export async function getInvite(db: Db, token: string, now = new Date()): Promise<InviteInfo | null> {
  if (!INVITE_RE.test(token)) {
    return null;
  }
  const rows = await db.query<InviteInfo>(
    `SELECT t.name AS "teamName", u.name AS "ownerName", i.email
       FROM team_invites i JOIN teams t ON t.id = i.team_id JOIN users u ON u.id = t.owner_user_id
      WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > $2`,
    [hashToken(token), now],
  );

  return rows[0] ?? null;
}

/**
 * Принимает приглашение. Аккаунт должен быть на тот же email, на который пришло письмо:
 * переход по ссылке из письма заодно подтверждает этот адрес.
 */
export async function acceptInvite(
  db: Db,
  user: User,
  token: string,
  now = new Date(),
): Promise<{ teamId: string } | { error: TeamError }> {
  if (!INVITE_RE.test(token)) {
    return { error: "invalid_invite" };
  }
  const rows = await db.query<{ teamId: string; email: string }>(
    `SELECT team_id::text AS "teamId", email FROM team_invites
      WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2`,
    [hashToken(token), now],
  );
  const invite = rows[0];

  if (!invite) {
    return { error: "invalid_invite" };
  }
  if (normalizeEmail(user.email) !== invite.email) {
    return { error: "wrong_email" };
  }
  if (await membershipOf(db, user.id)) {
    return { error: "already_in_team" };
  }
  const claimed = await db.query(
    "UPDATE team_invites SET accepted_at = $2 WHERE token_hash = $1 AND accepted_at IS NULL RETURNING 1",
    [hashToken(token), now],
  );

  if (!claimed.length) {
    return { error: "invalid_invite" };
  }
  await db.query("INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES ($1, $2, 'member', $3)", [
    invite.teamId,
    user.id,
    now,
  ]);
  await markEmailVerified(db, user.id, now);

  return { teamId: invite.teamId };
}

export async function revokeInvite(db: Db, owner: User, inviteId: string, now = new Date()): Promise<boolean> {
  const team = await ownedTeam(db, owner.id);

  if (!team || !/^[0-9a-f]{64}$/.test(inviteId)) {
    return false;
  }
  const rows = await db.query(
    "UPDATE team_invites SET revoked_at = $3 WHERE token_hash = $1 AND team_id = $2 AND revoked_at IS NULL RETURNING 1",
    [inviteId, team.id, now],
  );

  return rows.length > 0;
}

export async function removeMember(db: Db, owner: User, memberId: string): Promise<boolean> {
  const team = await ownedTeam(db, owner.id);

  if (!team || memberId === owner.id || !/^\d+$/.test(memberId)) {
    return false;
  }
  const rows = await db.query(
    "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2 AND role = 'member' RETURNING 1",
    [team.id, memberId],
  );

  return rows.length > 0;
}

export async function leaveTeam(db: Db, user: User): Promise<boolean> {
  const rows = await db.query("DELETE FROM team_members WHERE user_id = $1 AND role = 'member' RETURNING 1", [user.id]);

  return rows.length > 0;
}

/** Удаляет команду владельца: участники возвращаются на свои тарифы. */
export async function deleteTeam(db: Db, owner: User): Promise<boolean> {
  const rows = await db.query("DELETE FROM teams WHERE owner_user_id = $1 RETURNING 1", [owner.id]);

  return rows.length > 0;
}
