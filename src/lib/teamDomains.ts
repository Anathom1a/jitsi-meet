import { randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";

import { logAudit } from "./audit";
import { getAccount, TEAM_PLANS } from "./billing";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { seatsUsed, TEAM_SEATS } from "./teams";
import type { User } from "./users";

/**
 * Вход сотрудников по корпоративной почте. Владелец команды подтверждает домен компании записью DNS TXT
 * «chusoft-verify=<код>». После этого каждый, кто входит в кабинет с подтверждённым адресом @домен,
 * сам попадает в команду (пока есть места) — без приглашения. Публичные почтовые домены не принимаются.
 */
export const DOMAIN_TXT_PREFIX = "chusoft-verify=";
export const MAX_TEAM_DOMAINS = 5;

/** Публичные почтовые сервисы: адрес на них не говорит о принадлежности к компании. */
export const PUBLIC_EMAIL_DOMAINS = new Set([
  "mail.ru", "inbox.ru", "list.ru", "bk.ru", "internet.ru", "yandex.ru", "ya.ru", "yandex.com", "narod.ru",
  "rambler.ru", "lenta.ru", "autorambler.ru", "myrambler.ru", "ro.ru", "gmail.com", "googlemail.com",
  "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "yahoo.com",
  "proton.me", "protonmail.com", "vk.com", "mail.com", "gmx.com", "zoho.com", "aol.com", "tut.by", "ukr.net",
]);

export interface TeamDomain {
  domain: string;
  verifyToken: string;
  verifiedAt: Date | null;
  autoJoin: boolean;
}

export type DomainError = "not_owner" | "plan_required" | "domain" | "public_domain" | "taken" | "limit" | "not_found";

export type TxtResolver = (domain: string) => Promise<string[][]>;

/** Домен из ввода: «Romashka.RU», «@romashka.ru», «https://romashka.ru/» → «romashka.ru». */
export function normalizeDomain(input: string): string | null {
  let value = input.trim().toLowerCase().replace(/^@/, "");

  try {
    if (/^[a-z]+:\/\//.test(value)) {
      value = new URL(value).hostname;
    }
    value = value.replace(/\.$/, "").replace(/^www\./, "");
    // Кириллические домены (ромашка.рф) храним в punycode, как они приходят в email.
    value = new URL(`http://${value}`).hostname;
  } catch {
    return null;
  }

  return /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(value) ? value : null;
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");

  return at > 0 ? normalizeDomain(email.slice(at + 1)) : null;
}

async function ownedTeamId(db: Db, config: AppConfig, ownerId: string, now: Date): Promise<string | DomainError> {
  const rows = await db.query<{ id: string }>("SELECT id::text AS id FROM teams WHERE owner_user_id = $1", [ownerId]);

  if (!rows[0]) {
    return "not_owner";
  }
  const account = await getAccount(db, config, ownerId, now);

  return account.viaTeam || !TEAM_PLANS.includes(account.planId) ? "plan_required" : rows[0].id;
}

export async function listTeamDomains(db: Db, ownerId: string): Promise<TeamDomain[]> {
  return db.query<TeamDomain>(
    `SELECT d.domain, d.verify_token AS "verifyToken", d.verified_at AS "verifiedAt", d.auto_join AS "autoJoin"
       FROM team_domains d JOIN teams t ON t.id = d.team_id WHERE t.owner_user_id = $1 ORDER BY d.created_at`,
    [ownerId],
  );
}

export async function addTeamDomain(
  db: Db,
  config: AppConfig,
  owner: User,
  input: string,
  ip: string | null = null,
  now = new Date(),
): Promise<{ domain: string } | { error: DomainError }> {
  const teamId = await ownedTeamId(db, config, owner.id, now);

  if (teamId === "not_owner" || teamId === "plan_required") {
    return { error: teamId };
  }
  const domain = normalizeDomain(input);

  if (!domain) {
    return { error: "domain" };
  }
  if (PUBLIC_EMAIL_DOMAINS.has(domain)) {
    return { error: "public_domain" };
  }
  const existing = await db.query<{ teamId: string }>('SELECT team_id::text AS "teamId" FROM team_domains WHERE domain = $1', [
    domain,
  ]);

  if (existing[0]) {
    return existing[0].teamId === teamId ? { domain } : { error: "taken" };
  }
  const count = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM team_domains WHERE team_id = $1", [teamId]);

  if (Number(count[0].n) >= MAX_TEAM_DOMAINS) {
    return { error: "limit" };
  }
  await db.query("INSERT INTO team_domains (domain, team_id, verify_token, created_at) VALUES ($1, $2, $3, $4)", [
    domain,
    teamId,
    randomBytes(12).toString("hex"),
    now,
  ]);
  await logAudit(db, { orgId: owner.id, actorId: owner.id, action: "domain.added", details: domain, ip }, now);

  return { domain };
}

/**
 * Проверяет запись TXT. Домен один на весь сервис (первичный ключ), чужой подтверждённый домен не отбирается.
 * Возвращает verified: false, если записи пока нет (DNS обновляется до нескольких часов).
 */
export async function verifyTeamDomain(
  db: Db,
  config: AppConfig,
  owner: User,
  domain: string,
  ip: string | null = null,
  resolver: TxtResolver = resolveTxt,
  now = new Date(),
): Promise<{ verified: boolean } | { error: DomainError }> {
  const teamId = await ownedTeamId(db, config, owner.id, now);

  if (teamId === "not_owner" || teamId === "plan_required") {
    return { error: teamId };
  }
  const rows = await db.query<{ token: string; verifiedAt: Date | null }>(
    'SELECT verify_token AS token, verified_at AS "verifiedAt" FROM team_domains WHERE domain = $1 AND team_id = $2',
    [domain, teamId],
  );
  const row = rows[0];

  if (!row) {
    return { error: "not_found" };
  }
  if (row.verifiedAt) {
    return { verified: true };
  }
  let records: string[][] = [];

  try {
    records = await resolver(domain);
  } catch {
    // NXDOMAIN, ENODATA и т. п. — записи нет
  }
  const expected = `${DOMAIN_TXT_PREFIX}${row.token}`;

  if (!records.some((parts) => parts.join("").trim() === expected)) {
    return { verified: false };
  }
  await db.query("UPDATE team_domains SET verified_at = $3 WHERE domain = $1 AND team_id = $2", [domain, teamId, now]);
  await logAudit(db, { orgId: owner.id, actorId: owner.id, action: "domain.verified", details: domain, ip }, now);

  return { verified: true };
}

export async function setDomainAutoJoin(
  db: Db,
  owner: User,
  domain: string,
  autoJoin: boolean,
  ip: string | null = null,
  now = new Date(),
): Promise<boolean> {
  const rows = await db.query(
    `UPDATE team_domains d SET auto_join = $3 FROM teams t
      WHERE d.team_id = t.id AND t.owner_user_id = $1 AND d.domain = $2 RETURNING 1`,
    [owner.id, domain, autoJoin],
  );

  if (rows.length) {
    await logAudit(
      db,
      {
        orgId: owner.id,
        actorId: owner.id,
        action: "domain.auto_join",
        details: `${domain}: ${autoJoin ? "включён" : "выключен"}`,
        ip,
      },
      now,
    );
  }

  return rows.length > 0;
}

export async function removeTeamDomain(
  db: Db,
  owner: User,
  domain: string,
  ip: string | null = null,
  now = new Date(),
): Promise<boolean> {
  const rows = await db.query(
    "DELETE FROM team_domains d USING teams t WHERE d.team_id = t.id AND t.owner_user_id = $1 AND d.domain = $2 RETURNING 1",
    [owner.id, domain],
  );

  if (rows.length) {
    await logAudit(db, { orgId: owner.id, actorId: owner.id, action: "domain.removed", details: domain, ip }, now);
  }

  return rows.length > 0;
}

/**
 * Принимает сотрудника в команду по подтверждённому домену его почты. Вызывается после входа и после
 * подтверждения email. Ничего не делает, если адрес не подтверждён, пользователь уже в команде,
 * у владельца нет «Бизнеса» или места закончились.
 */
export async function joinTeamByDomain(db: Db, config: AppConfig, user: User, now = new Date()): Promise<string | null> {
  const domain = user.emailVerified ? emailDomain(user.email) : null;

  if (!domain || PUBLIC_EMAIL_DOMAINS.has(domain)) {
    return null;
  }
  const rows = await db.query<{ teamId: string; ownerId: string }>(
    `SELECT d.team_id::text AS "teamId", t.owner_user_id::text AS "ownerId"
       FROM team_domains d JOIN teams t ON t.id = d.team_id
      WHERE d.domain = $1 AND d.verified_at IS NOT NULL AND d.auto_join`,
    [domain],
  );
  const match = rows[0];

  if (!match || match.ownerId === user.id) {
    return null;
  }
  const member = await db.query("SELECT 1 FROM team_members WHERE user_id = $1", [user.id]);

  if (member.length) {
    return null;
  }
  const account = await getAccount(db, config, match.ownerId, now);

  if (account.viaTeam || !TEAM_PLANS.includes(account.planId) || (await seatsUsed(db, match.teamId, now)) >= TEAM_SEATS) {
    return null;
  }
  const inserted = await db.query(
    `INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES ($1, $2, 'member', $3)
     ON CONFLICT DO NOTHING RETURNING 1`,
    [match.teamId, user.id, now],
  );

  if (!inserted.length) {
    return null;
  }
  // Приглашение на этот адрес больше не нужно и не должно занимать место.
  await db.query(
    "UPDATE team_invites SET revoked_at = $3 WHERE team_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL",
    [match.teamId, user.email, now],
  );
  await logAudit(db, { orgId: match.ownerId, actorId: user.id, action: "team.member_joined_domain", details: user.email }, now);

  return match.teamId;
}
