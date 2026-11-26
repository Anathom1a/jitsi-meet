import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  accentPalette,
  brandingForRoom,
  companyBackgroundUrl,
  defaultBranding,
  detectImageType,
  getBranding,
  getBrandingImage,
  LOGO_MAX_BYTES,
  recordBrandedRoom,
  removeBrandingImage,
  roomFromFqn,
  saveBrandingImage,
  saveBrandingSettings,
} from "./branding";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DAY_MS } from "./subscription";
import { createUser, type User } from "./users";

const config = {
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  appUrl: "https://my.chusoft.ru",
  graceDays: 3,
  periodDays: 30,
} as AppConfig;

const NOW = new Date("2026-11-25T10:00:00Z");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SVG = new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>');

let db: Db;
let boss: User;
let anna: User;

async function subscribe(userId: string, planId: string, endsInDays = 30) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, current_period_end = EXCLUDED.current_period_end`,
    [userId, planId, new Date(NOW.getTime() + endsInDays * DAY_MS)],
  );
}

async function brand() {
  await subscribe(boss.id, "business");
  expect(await saveBrandingSettings(db, config, boss.id, { accentColor: "#FF0000", backgroundColor: "#ffffff",
    logoClickUrl: "https://boss.ru" }, NOW)).toEqual({ ok: true });
  expect(await saveBrandingImage(db, config, boss.id, "logo", PNG, NOW)).toEqual({ ok: true });
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  boss = (await createUser(db, { email: "boss@example.ru", name: "Босс", password: "secret123" }))!;
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("branding", () => {
  it("only Business owners can brand; input is validated", async () => {
    expect(await saveBrandingSettings(db, config, boss.id, {}, NOW)).toEqual({ error: "plan_required" });
    await subscribe(boss.id, "pro");
    expect(await saveBrandingImage(db, config, boss.id, "logo", PNG, NOW)).toEqual({ error: "plan_required" });
    await subscribe(boss.id, "business");
    expect(await saveBrandingSettings(db, config, boss.id, { accentColor: "red" }, NOW)).toEqual({ error: "color" });
    expect(await saveBrandingSettings(db, config, boss.id, { logoClickUrl: "http://boss.ru" }, NOW)).toEqual({ error: "url" });
    expect(await saveBrandingSettings(db, config, boss.id, { logoClickUrl: "javascript:alert(1)" }, NOW))
      .toEqual({ error: "url" });
    expect(await saveBrandingImage(db, config, boss.id, "logo", new Uint8Array(LOGO_MAX_BYTES + 1).fill(0x89), NOW))
      .toEqual({ error: "image_size" });
    expect(await saveBrandingImage(db, config, boss.id, "logo", new TextEncoder().encode("<html>"), NOW))
      .toEqual({ error: "image_type" });
    // SVG — только логотип: фон показывается во всю страницу
    expect(await saveBrandingImage(db, config, boss.id, "background", SVG, NOW)).toEqual({ error: "image_type" });
    expect(await saveBrandingImage(db, config, boss.id, "logo", SVG, NOW)).toEqual({ ok: true });
  });

  it("detects image types by content", () => {
    expect(detectImageType(PNG, "logo")).toBe("image/png");
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "background")).toBe("image/jpeg");
    expect(detectImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "), "background")).toBe("image/webp");
    expect(detectImageType(SVG, "logo")).toBe("image/svg+xml");
    expect(detectImageType(new TextEncoder().encode("<svgx>"), "logo")).toBeNull();
  });

  it("serves the company branding for its rooms, default for others", async () => {
    await brand();
    const branding = (await getBranding(db, boss.id))!;

    await db.query("INSERT INTO personal_rooms (user_id, name) VALUES ($1, 'boss-room')", [boss.id]);
    const result = await brandingForRoom(db, config, "boss-room", NOW);

    expect(result).toMatchObject({
      backgroundColor: "#ffffff",
      logoClickUrl: "https://boss.ru/",
      logoImageUrl: `https://my.chusoft.ru/api/branding/${branding.publicId}/logo?v=${NOW.getTime()}`,
      inviteDomain: "meet.chusoft.ru",
    });
    expect(result.backgroundImageUrl).toBeUndefined();
    expect(result.customTheme.palette).toEqual(accentPalette("#ff0000"));
    expect(await brandingForRoom(db, config, "chuzhaya-komnata", NOW)).toEqual(defaultBranding(config));
    expect(await brandingForRoom(db, config, null, NOW)).toEqual(defaultBranding(config));

    const image = await getBrandingImage(db, branding.publicId, "logo");

    expect(image?.type).toBe("image/png");
    expect([...image!.bytes]).toEqual([...PNG]);
    expect(await getBrandingImage(db, branding.publicId, "background")).toBeNull();
    await removeBrandingImage(db, boss.id, "logo", NOW);
    expect((await brandingForRoom(db, config, "boss-room", NOW)).logoImageUrl).toBe(defaultBranding(config).logoImageUrl);
  });

  it("finds the owner of webinar, embed, ad-hoc and scheduled rooms", async () => {
    await brand();
    const branded = (room: string) => brandingForRoom(db, config, room, NOW).then(b => b.backgroundColor === "#ffffff");

    await db.query("INSERT INTO webinars (owner_user_id, room, title) VALUES ($1, 'vebinar-0123456789ab', 'В')", [boss.id]);
    expect(await branded("vebinar-0123456789ab")).toBe(true);
    expect(await branded(`c${boss.id}-sajt`)).toBe(true);
    expect(await branded(`tenant/c${boss.id}-sajt`)).toBe(true);
    expect(await branded(`c${anna.id}-sajt`)).toBe(false);

    expect(await branded("planerka-1")).toBe(false);
    await recordBrandedRoom(db, config, "planerka-1", boss.id, NOW);
    expect(await branded("planerka-1")).toBe(true);
    // без брендинга комната не запоминается
    await recordBrandedRoom(db, config, "planerka-2", anna.id, NOW);
    expect(await db.query("SELECT 1 FROM branded_rooms WHERE room = 'planerka-2'")).toHaveLength(0);
    // через 30 дней разовая комната освобождается
    expect((await brandingForRoom(db, config, "planerka-1", new Date(NOW.getTime() + 31 * DAY_MS))).backgroundColor)
      .toBe(defaultBranding(config).backgroundColor);

    await db.query(
      `INSERT INTO scheduled_meetings (user_id, uid, title, room, starts_at, duration_min) VALUES ($1, 'u1', 'Т', 'sozvon-x', $2, 30)`,
      [boss.id, new Date(NOW.getTime() + DAY_MS)],
    );
    expect(await branded("sozvon-x")).toBe(true);
    expect(roomFromFqn("Boss-Room")).toBe("boss-room");
    expect(roomFromFqn("bad room!")).toBeNull();
  });

  it("team members get the owner's branding; it stops with the owner's plan", async () => {
    await brand();
    await db.query("INSERT INTO teams (owner_user_id, name) VALUES ($1, 'Ромашка')", [boss.id]);
    await db.query(
      "INSERT INTO team_members (team_id, user_id, role) SELECT id, $1::bigint, 'owner' FROM teams UNION ALL SELECT id, $2::bigint, 'member' FROM teams",
      [boss.id, anna.id],
    );
    await db.query("INSERT INTO personal_rooms (user_id, name) VALUES ($1, 'anna-room')", [anna.id]);

    expect((await brandingForRoom(db, config, "anna-room", NOW)).backgroundColor).toBe("#ffffff");
    // участник команды не настраивает свой брендинг
    expect(await saveBrandingSettings(db, config, anna.id, {}, NOW)).toEqual({ error: "plan_required" });

    await subscribe(boss.id, "business", -10);
    expect(await brandingForRoom(db, config, "anna-room", NOW)).toEqual(defaultBranding(config));
  });

  it("company virtual background: in the room's list and switched on for employees", async () => {
    await brand();
    expect(await saveBrandingImage(db, config, boss.id, "virtual", SVG, NOW)).toEqual({ error: "image_type" });
    expect(await saveBrandingImage(db, config, boss.id, "virtual", PNG, NOW)).toEqual({ ok: true });
    await db.query("INSERT INTO personal_rooms (user_id, name) VALUES ($1, 'boss-room')", [boss.id]);
    await db.query("INSERT INTO teams (owner_user_id, name) VALUES ($1, 'Ромашка')", [boss.id]);
    await db.query(
      "INSERT INTO team_members (team_id, user_id, role) SELECT id, $1::bigint, 'owner' FROM teams UNION ALL SELECT id, $2::bigint, 'member' FROM teams",
      [boss.id, anna.id],
    );
    const branding = (await getBranding(db, boss.id))!;
    const url = `https://my.chusoft.ru/api/branding/${branding.publicId}/virtual?v=${NOW.getTime()}`;

    expect(branding.virtualBackgroundDefault).toBe(true);
    expect((await brandingForRoom(db, config, "boss-room", NOW)).virtualBackgrounds).toEqual([{ src: url, tooltip: "companyBackground" }]);
    expect(defaultBranding(config).virtualBackgrounds).toBeUndefined();
    expect(await getBrandingImage(db, branding.publicId, "virtual")).toEqual({ bytes: PNG, type: "image/png" });
    expect(await companyBackgroundUrl(db, config, boss.id, NOW)).toBe(url);
    expect(await companyBackgroundUrl(db, config, anna.id, NOW)).toBe(url);

    // без «включать автоматически» фон только в списке
    await saveBrandingSettings(db, config, boss.id, { virtualBackgroundDefault: false }, NOW);
    expect(await companyBackgroundUrl(db, config, anna.id, NOW)).toBeNull();
    expect((await brandingForRoom(db, config, "boss-room", NOW)).virtualBackgrounds).toHaveLength(1);

    await saveBrandingSettings(db, config, boss.id, { virtualBackgroundDefault: true }, NOW);
    await removeBrandingImage(db, boss.id, "virtual", NOW);
    expect(await companyBackgroundUrl(db, config, boss.id, NOW)).toBeNull();
    expect((await brandingForRoom(db, config, "boss-room", NOW)).virtualBackgrounds).toBeUndefined();
  });
});
