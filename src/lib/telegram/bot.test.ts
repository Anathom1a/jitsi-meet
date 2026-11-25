import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "../accountDeletion";
import type { AppConfig } from "../config";
import { type Db, openDb } from "../db";
import { saveRoom } from "../personalRooms";
import { createUser, type User } from "../users";

import { handleUpdate, parseCommand, type TelegramUpdate } from "./bot";
import { MockTelegramClient } from "./client";
import { consumeLinkToken, createLinkToken, getLinkByChat, getLinkByUser, LINK_TTL_MIN } from "./linking";

const config = {
  appUrl: "https://my.chusoft.ru",
  meetUrl: "https://meet.chusoft.ru",
  telegramBotUsername: "ChusoftMeetBot",
} as AppConfig;

const CHAT = 555001;

let db: Db;
let tg: MockTelegramClient;
let user: User;

function msg(text: string, opts: { chatId?: number; fromId?: number; type?: "private" | "group" } = {}): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      chat: { id: opts.chatId ?? CHAT, type: opts.type ?? "private" },
      from: { id: opts.fromId ?? CHAT, username: "anna_tg" },
      text,
    },
  };
}

async function send(text: string, opts?: Parameters<typeof msg>[1]) {
  await handleUpdate(db, tg, config, msg(text, opts));

  return tg.sent[0];
}

async function link() {
  const token = await createLinkToken(db, user.id);

  await send(`/start ${token}`);
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  tg = new MockTelegramClient();
  user = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("command parsing", () => {
  it("parses commands with bot mention and arguments", () => {
    expect(parseCommand("/vstrecha planerka", "ChusoftMeetBot")).toEqual({ name: "vstrecha", args: "planerka" });
    expect(parseCommand("/VSTRECHA@chusoftmeetbot  team 42 ", "ChusoftMeetBot")).toEqual({
      name: "vstrecha",
      args: "team 42",
    });
    expect(parseCommand("/vstrecha@OtherBot", "ChusoftMeetBot")).toBeNull();
    expect(parseCommand("привет", "ChusoftMeetBot")).toBeNull();
  });
});

describe("linking", () => {
  it("links the chat with a one-time token", async () => {
    const reply = await (async () => {
      const token = await createLinkToken(db, user.id);

      return send(`/start ${token}`);
    })();

    expect(reply.text).toContain("Аккаунт привязан");
    expect(await getLinkByUser(db, user.id)).toEqual({ userId: user.id, chatId: CHAT, username: "anna_tg" });
  });

  it("tokens work once and expire", async () => {
    const now = new Date("2026-11-25T10:00:00Z");
    const token = await createLinkToken(db, user.id, now);

    expect(
      await consumeLinkToken(db, token, { chatId: CHAT }, new Date(now.getTime() + (LINK_TTL_MIN + 1) * 60_000)),
    ).toEqual({ linked: false, reason: "invalid" });

    const fresh = await createLinkToken(db, user.id);

    expect((await consumeLinkToken(db, fresh, { chatId: CHAT })).linked).toBe(true);
    expect((await consumeLinkToken(db, fresh, { chatId: CHAT })).linked).toBe(false);
    expect((await send("/start garbage")).text).toContain("устарела");
  });

  it("a new token invalidates the previous one; relinking moves the chat", async () => {
    const first = await createLinkToken(db, user.id);
    const second = await createLinkToken(db, user.id);

    expect((await consumeLinkToken(db, first, { chatId: CHAT })).linked).toBe(false);
    await consumeLinkToken(db, second, { chatId: CHAT });

    const other = (await createUser(db, { email: "b@example.ru", name: "Б", password: "secret123" }))!;

    await consumeLinkToken(db, await createLinkToken(db, other.id), { chatId: CHAT });
    expect((await getLinkByChat(db, CHAT))?.userId).toBe(other.id);
    expect(await getLinkByUser(db, user.id)).toBeNull();
  });

  it("links only in private chats", async () => {
    const token = await createLinkToken(db, user.id);

    await send(`/start ${token}`, { type: "group", chatId: -100 });
    expect(await getLinkByUser(db, user.id)).toBeNull();
  });

  it("unlink and account deletion remove the link", async () => {
    await link();
    expect((await send("/unlink")).text).toBe("Аккаунт отвязан.");
    expect(await getLinkByUser(db, user.id)).toBeNull();

    await link();
    await deleteAccount(db, undefined, config, user, "secret123");
    expect(await getLinkByChat(db, CHAT)).toBeNull();
  });
});

describe("meetings", () => {
  it("asks to link first", async () => {
    expect((await send("/vstrecha")).text).toContain("Сначала привяжите");
  });

  it("creates a meeting with organizer and guest links", async () => {
    await link();
    const reply = await send("/vstrecha Планёрка Team");

    expect(reply.text).toContain("team");
    expect(reply.text).toContain("https://meet.chusoft.ru/team");
    expect(reply.buttons).toEqual([
      [ { text: "Войти организатором", url: "https://my.chusoft.ru/meet/team" } ],
      [ { text: "Ссылка для участников", url: "https://meet.chusoft.ru/team" } ],
    ]);
  });

  it("generates a room name and works from a group for a linked user", async () => {
    await link();
    const reply = await send("/vstrecha@ChusoftMeetBot", { type: "group", chatId: -100500 });

    expect(reply.chatId).toBe(-100500);
    expect(reply.buttons?.[1][0].url).toMatch(/^https:\/\/meet\.chusoft\.ru\/(vstrecha|sozvon|planerka|obsuzhdenie|razgovor)-/);
  });

  it("rejects bad names and somebody else's personal room", async () => {
    const other = (await createUser(db, { email: "b@example.ru", name: "Б", password: "secret123" }))!;

    await saveRoom(db, other.id, { name: "boris", lobby: true, password: null });
    await link();
    expect((await send("/vstrecha !!")).text).toContain("латиница");
    expect((await send("/vstrecha boris")).text).toContain("другого пользователя");
  });

  it("/room shows the personal room", async () => {
    await link();
    expect((await send("/room")).text).toContain("Постоянной комнаты нет");
    await saveRoom(db, user.id, { name: "anna", lobby: true, password: null });
    expect((await send("/room")).buttons?.[0][0].url).toBe("https://my.chusoft.ru/meet/anna");
  });

  it("stays quiet in groups for non-commands and ignores bots", async () => {
    await send("просто сообщение", { type: "group", chatId: -1 });
    await handleUpdate(db, tg, config, {
      update_id: 2,
      message: { message_id: 2, chat: { id: CHAT, type: "private" }, from: { id: 1, is_bot: true }, text: "/help" },
    });
    expect(tg.sent).toHaveLength(0);
    expect((await send("привет")).text).toContain("/vstrecha");
  });

  it("escapes HTML in replies", async () => {
    expect((await send("/help")).text).not.toMatch(/<(?!\/?(b|code)>)/);
  });
});
