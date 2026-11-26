import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { auditCsv, listAudit, logAudit, pruneAudit } from "./audit";
import { getAccount } from "./billing";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DAY_MS } from "./subscription";
import {
  addTeamDomain,
  emailDomain,
  joinTeamByDomain,
  listTeamDomains,
  normalizeDomain,
  removeTeamDomain,
  setDomainAutoJoin,
  type TxtResolver,
  verifyTeamDomain,
} from "./teamDomains";
import { createTeam, getTeamForUser, TEAM_SEATS } from "./teams";
import { createUser, markEmailVerified, type User } from "./users";

const config = { appUrl: "https://my.chusoft.ru", graceDays: 3 } as AppConfig;
const NOW = new Date("2026-11-25T10:00:00Z");

let db: Db;
let owner: User;

async function subscribe(userId: string, planId: string, endsInDays = 30) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, current_period_end = EXCLUDED.current_period_end`,
    [userId, planId, new Date(Date.now() + endsInDays * DAY_MS)],
  );
}

async function employee(email: string, verified = true): Promise<User> {
  const user = (await createUser(db, { email, name: email.split("@")[0], password: "secret123" }))!;

  if (verified) {
    await markEmailVerified(db, user.id, NOW);
  }

  return { ...user, emailVerified: verified };
}

/** DNS-заглушка: TXT-записи по домену. */
function dns(records: Record<string, string[][]>): TxtResolver {
  return async (domain) => {
    if (!records[domain]) {
      throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
    }

    return records[domain];
  };
}

async function verifiedDomain(domain = "romashka.ru") {
  await subscribe(owner.id, "business");
  await createTeam(db, config, owner, "Ромашка");
  expect(await addTeamDomain(db, config, owner, domain, "10.0.0.1", NOW)).toEqual({ domain });
  const [{ verifyToken }] = await listTeamDomains(db, owner.id);
  const resolver = dns({ [domain]: [["v=spf1 -all"], ["chusoft-verify=", verifyToken]] });

  expect(await verifyTeamDomain(db, config, owner, domain, null, resolver, NOW)).toEqual({ verified: true });
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  owner = (await createUser(db, { email: "boss@romashka.ru", name: "Босс", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("corporate domains", () => {
  it("normalizes domains and email domains", () => {
    expect(normalizeDomain(" @Romashka.RU ")).toBe("romashka.ru");
    expect(normalizeDomain("https://www.romashka.ru/about")).toBe("romashka.ru");
    expect(normalizeDomain("ромашка.рф")).toBe("xn--80aa3agjl3d.xn--p1ai");
    expect(normalizeDomain("localhost")).toBeNull();
    expect(normalizeDomain("bad domain.ru")).toBeNull();
    expect(emailDomain("Anna@Romashka.ru")).toBe("romashka.ru");
  });

  it("only a Business team owner adds company domains; public mail is refused", async () => {
    expect(await addTeamDomain(db, config, owner, "romashka.ru")).toEqual({ error: "not_owner" });
    await subscribe(owner.id, "business");
    await createTeam(db, config, owner, "Ромашка");
    expect(await addTeamDomain(db, config, owner, "mail.ru")).toEqual({ error: "public_domain" });
    expect(await addTeamDomain(db, config, owner, "not a domain")).toEqual({ error: "domain" });
    expect(await addTeamDomain(db, config, owner, "romashka.ru")).toEqual({ domain: "romashka.ru" });

    const rival = (await createUser(db, { email: "boss@rival.ru", name: "Соперник", password: "secret123" }))!;

    await subscribe(rival.id, "business");
    await createTeam(db, config, rival, "Соперник");
    expect(await addTeamDomain(db, config, rival, "romashka.ru")).toEqual({ error: "taken" });
  });

  it("verifies the domain by a DNS TXT record", async () => {
    await subscribe(owner.id, "business");
    await createTeam(db, config, owner, "Ромашка");
    await addTeamDomain(db, config, owner, "romashka.ru", null, NOW);
    const [{ verifyToken }] = await listTeamDomains(db, owner.id);

    expect(await verifyTeamDomain(db, config, owner, "romashka.ru", null, dns({}), NOW)).toEqual({ verified: false });
    expect(await verifyTeamDomain(db, config, owner, "romashka.ru", null, dns({ "romashka.ru": [["chusoft-verify=wrong"]] }), NOW))
      .toEqual({ verified: false });
    expect(await verifyTeamDomain(db, config, owner, "other.ru", null, dns({}), NOW)).toEqual({ error: "not_found" });
    expect(
      await verifyTeamDomain(db, config, owner, "romashka.ru", null, dns({ "romashka.ru": [[`chusoft-verify=${verifyToken}`]] }), NOW),
    ).toEqual({ verified: true });
    expect((await listTeamDomains(db, owner.id))[0].verifiedAt).toEqual(NOW);
  });

  it("employees with a verified company email join the team by themselves", async () => {
    await verifiedDomain();
    const unverified = await employee("oleg@romashka.ru", false);
    const anna = await employee("anna@romashka.ru");
    const stranger = await employee("ivan@example.ru");

    expect(await joinTeamByDomain(db, config, unverified, NOW)).toBeNull();
    expect(await joinTeamByDomain(db, config, stranger, NOW)).toBeNull();
    expect(await joinTeamByDomain(db, config, anna, NOW)).not.toBeNull();
    // повторный вход ничего не меняет
    expect(await joinTeamByDomain(db, config, anna, NOW)).toBeNull();
    expect((await getAccount(db, config, anna.id)).viaTeam).toBe(true);
    expect((await getTeamForUser(db, owner.id))!.members.map(m => m.email)).toContain("anna@romashka.ru");

    const log = await listAudit(db, owner.id);

    expect(log.map(e => e.action)).toEqual(["team.member_joined_domain", "domain.verified", "domain.added"]);
    expect(log[0]).toMatchObject({ actorEmail: "anna@romashka.ru", details: "anna@romashka.ru" });
    expect(log[2].ip).toBe("10.0.0.1");
  });

  it("respects seats, the auto-join switch and the owner's plan", async () => {
    await verifiedDomain();
    await setDomainAutoJoin(db, owner, "romashka.ru", false, null, NOW);
    expect(await joinTeamByDomain(db, config, await employee("a@romashka.ru"), NOW)).toBeNull();
    await setDomainAutoJoin(db, owner, "romashka.ru", true, null, NOW);

    for (let i = 1; i < TEAM_SEATS; i++) {
      expect(await joinTeamByDomain(db, config, await employee(`e${i}@romashka.ru`), NOW)).not.toBeNull();
    }
    expect(await joinTeamByDomain(db, config, await employee("extra@romashka.ru"), NOW)).toBeNull();

    await subscribe(owner.id, "business", -10);
    await db.query("DELETE FROM team_members WHERE role = 'member'");
    expect(await joinTeamByDomain(db, config, await employee("late@romashka.ru"), NOW)).toBeNull();

    expect(await removeTeamDomain(db, owner, "romashka.ru", null, NOW)).toBe(true);
    expect(await listTeamDomains(db, owner.id)).toEqual([]);
  });
});

describe("audit log", () => {
  it("logs to the team owner's journal, exports CSV and prunes old entries", async () => {
    await subscribe(owner.id, "business");
    await createTeam(db, config, owner, "Ромашка");
    const anna = await employee("anna@romashka.ru");

    await db.query("INSERT INTO team_members (team_id, user_id, role) SELECT id, $1::bigint, 'member' FROM teams", [anna.id]);
    // действие участника команды попадает в журнал владельца
    await logAudit(db, { actorId: anna.id, action: "webinar.created", details: "=HYPERLINK(\"x\")" }, NOW);
    await logAudit(db, { actorId: owner.id, action: "branding.saved" }, new Date(NOW.getTime() - 400 * DAY_MS));

    const log = await listAudit(db, owner.id);

    expect(log).toHaveLength(2);
    const csv = auditCsv(log);

    expect(csv.startsWith("﻿Время (МСК);Кто;Действие;Подробности;IP\r\n")).toBe(true);
    expect(csv).toContain("Создан вебинар");
    // формулы Excel обезврежены
    expect(csv).toContain("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(await pruneAudit(db, NOW)).toBe(1);
    expect(await listAudit(db, owner.id)).toHaveLength(1);
  });
});
