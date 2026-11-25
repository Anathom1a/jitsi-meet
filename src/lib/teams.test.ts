import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "./accountDeletion";
import { getAccount } from "./billing";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { DAY_MS } from "./subscription";
import {
  acceptInvite,
  createTeam,
  deleteTeam,
  getInvite,
  getTeamForUser,
  INVITE_TTL_DAYS,
  inviteMember,
  leaveTeam,
  removeMember,
  revokeInvite,
  TEAM_SEATS,
} from "./teams";
import { createUser, getUserById, type User } from "./users";

const config = { appUrl: "https://my.chusoft.ru", graceDays: 3 } as AppConfig;
const NOW = new Date("2026-11-25T10:00:00Z");

let db: Db;
let mailer: DevMailer;
let owner: User;
let anna: User;

async function subscribe(userId: string, planId: string, endsInDays = 30) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, current_period_end = EXCLUDED.current_period_end`,
    [userId, planId, new Date(Date.now() + endsInDays * DAY_MS)],
  );
}

function tokenFromMail(to: string): string {
  return mailer.outbox.find(m => m.to === to)!.text.match(/token=([A-Za-z0-9_-]+)/)![1];
}

async function teamWithAnna() {
  await subscribe(owner.id, "business");
  await createTeam(db, config, owner, "Отдел продаж");
  await inviteMember(db, config, mailer, owner, "Anna@Example.ru", NOW);
  const result = await acceptInvite(db, anna, tokenFromMail("anna@example.ru"), NOW);

  expect("teamId" in result).toBe(true);
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  owner = (await createUser(db, { email: "boss@example.ru", name: "Босс", password: "secret123" }))!;
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("teams", () => {
  it("only an own Business plan can create a team", async () => {
    expect(await createTeam(db, config, owner, "Команда")).toEqual({ error: "plan_required" });
    await subscribe(owner.id, "pro");
    expect(await createTeam(db, config, owner, "Команда")).toEqual({ error: "plan_required" });
    await subscribe(owner.id, "business");
    expect(await createTeam(db, config, owner, "  ")).toEqual({ error: "name" });
    expect(await createTeam(db, config, owner, "Команда")).toHaveProperty("teamId");
    expect(await createTeam(db, config, owner, "Ещё одна")).toEqual({ error: "already_in_team" });
  });

  it("members get the owner's Business plan while it is active", async () => {
    await teamWithAnna();
    const account = await getAccount(db, config, anna.id);

    expect(account).toMatchObject({ planId: "business", viaTeam: true, team: { name: "Отдел продаж", role: "member" } });
    expect((await getAccount(db, config, owner.id))).toMatchObject({ planId: "business", viaTeam: false, team: { role: "owner" } });

    // подписка владельца закончилась (с учётом льготного периода) — участник на своём тарифе
    await subscribe(owner.id, "business", -10);
    expect(await getAccount(db, config, anna.id)).toMatchObject({ planId: "free", viaTeam: false });
  });

  it("a member's own better plan is kept", async () => {
    await teamWithAnna();
    await subscribe(owner.id, "pro"); // владелец понизил тариф — команда даёт только «Бизнес»
    await subscribe(anna.id, "pro");
    expect(await getAccount(db, config, anna.id)).toMatchObject({ planId: "pro", viaTeam: false });
  });

  it("invite email, info and acceptance verifies the email", async () => {
    await teamWithAnna();
    const mail = mailer.outbox.find(m => m.to === "anna@example.ru")!;

    expect(mail.subject).toContain("Босс приглашает вас в команду «Отдел продаж»");
    expect(mail.text).toContain("https://my.chusoft.ru/team/join?token=");
    expect((await getUserById(db, anna.id))?.emailVerified).toBe(true);
    expect(await getInvite(db, tokenFromMail("anna@example.ru"), NOW)).toBeNull(); // уже принято
  });

  it("the invite works only for the invited email, once, and expires", async () => {
    await subscribe(owner.id, "business");
    await createTeam(db, config, owner, "Команда");
    const oleg = (await createUser(db, { email: "oleg@example.ru", name: "Олег", password: "secret123" }))!;

    await inviteMember(db, config, mailer, owner, "anna@example.ru", NOW);
    const token = tokenFromMail("anna@example.ru");

    expect(await getInvite(db, token, NOW)).toMatchObject({ teamName: "Команда", ownerName: "Босс", email: "anna@example.ru" });
    expect(await acceptInvite(db, oleg, token, NOW)).toEqual({ error: "wrong_email" });
    expect(await acceptInvite(db, anna, token, new Date(NOW.getTime() + (INVITE_TTL_DAYS + 1) * DAY_MS)))
      .toEqual({ error: "invalid_invite" });
    expect(await acceptInvite(db, anna, token, NOW)).toHaveProperty("teamId");
    expect(await acceptInvite(db, anna, token, NOW)).toEqual({ error: "invalid_invite" });
    expect(await acceptInvite(db, anna, "garbage", NOW)).toEqual({ error: "invalid_invite" });
  });

  it("one team per user; owners cannot join other teams", async () => {
    await teamWithAnna();
    const other = (await createUser(db, { email: "other@example.ru", name: "Другой", password: "secret123" }))!;

    await subscribe(other.id, "business");
    await createTeam(db, config, other, "Другая");
    await inviteMember(db, config, mailer, other, "anna@example.ru", NOW);
    await inviteMember(db, config, mailer, other, "boss@example.ru", NOW);
    const annaToken = mailer.outbox.filter(m => m.to === "anna@example.ru")[0].text.match(/token=([A-Za-z0-9_-]+)/)![1];

    expect(await acceptInvite(db, anna, annaToken, NOW)).toEqual({ error: "already_in_team" });
    expect(await acceptInvite(db, owner, tokenFromMail("boss@example.ru"), NOW)).toEqual({ error: "already_in_team" });
  });

  it(`limits seats to ${TEAM_SEATS} including pending invites; re-inviting replaces`, async () => {
    await subscribe(owner.id, "business");
    await createTeam(db, config, owner, "Команда");
    for (let i = 1; i < TEAM_SEATS; i++) {
      expect(await inviteMember(db, config, mailer, owner, `u${i}@example.ru`, NOW)).toEqual({ invited: true });
    }
    expect(await inviteMember(db, config, mailer, owner, "extra@example.ru", NOW)).toEqual({ error: "seats" });
    expect(await inviteMember(db, config, mailer, owner, "u1@example.ru", NOW)).toEqual({ invited: true });

    const team = await getTeamForUser(db, owner.id, NOW);

    expect(team?.invites).toHaveLength(TEAM_SEATS - 1);
    expect(await revokeInvite(db, owner, team!.invites[0].id, NOW)).toBe(true);
    expect(await inviteMember(db, config, mailer, owner, "extra@example.ru", NOW)).toEqual({ invited: true });
    expect(await inviteMember(db, config, mailer, owner, "boss@example.ru", NOW)).toEqual({ error: "already_member" });
    expect(await inviteMember(db, config, mailer, owner, "nope", NOW)).toEqual({ error: "email" });
  });

  it("only the owner manages; members can leave", async () => {
    await teamWithAnna();
    expect(await inviteMember(db, config, mailer, anna, "x@example.ru", NOW)).toEqual({ error: "not_owner" });
    expect(await removeMember(db, anna, owner.id)).toBe(false);
    expect(await leaveTeam(db, owner)).toBe(false); // владелец не может просто выйти
    expect(await leaveTeam(db, anna)).toBe(true);
    expect(await getAccount(db, config, anna.id)).toMatchObject({ planId: "free", team: null });
  });

  it("removing a member and deleting the team", async () => {
    await teamWithAnna();
    expect(await removeMember(db, owner, anna.id)).toBe(true);
    expect((await getAccount(db, config, anna.id)).team).toBeNull();

    await inviteMember(db, config, mailer, owner, "anna@example.ru", NOW);
    await acceptInvite(db, anna, mailer.outbox[0].text.match(/token=([A-Za-z0-9_-]+)/)![1], NOW);
    expect(await deleteTeam(db, owner)).toBe(true);
    expect((await getAccount(db, config, anna.id)).team).toBeNull();
    expect((await getAccount(db, config, owner.id)).team).toBeNull();
  });

  it("deleting the owner's account dissolves the team", async () => {
    await teamWithAnna();
    await deleteAccount(db, undefined, config, owner, "secret123");
    expect(await getAccount(db, config, anna.id)).toMatchObject({ planId: "free", team: null });
  });
});
