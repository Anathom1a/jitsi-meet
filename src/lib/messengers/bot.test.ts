import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "../config";
import { type Db, openDb } from "../db";
import { createUser, type User } from "../users";

import {
  createMessengerLinkToken,
  fromMaxUpdate,
  fromVkEvent,
  getMessengerLink,
  handleMessengerMessage,
  messengerStartUrl,
  parseMessengerCommand,
} from "./bot";
import { MaxClient, MockMessengerClient, VkClient } from "./clients";

const config = { appUrl: "https://my.chusoft.ru", meetUrl: "https://meet.chusoft.ru" } as AppConfig;
const NOW = new Date("2026-12-01T09:00:00Z");

let db: Db;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  user = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("messenger bots", () => {
  it("parses commands with and without a slash, in Russian, with a VK mention", () => {
    expect(parseMessengerCommand("/vstrecha planerka")).toEqual({ command: "meet", args: "planerka" });
    expect(parseMessengerCommand("Встреча планёрка отдела")).toEqual({ command: "meet", args: "планёрка отдела" });
    expect(parseMessengerCommand("[club123|@chusoft] комната")).toEqual({ command: "room", args: "" });
    expect(parseMessengerCommand("/help@chusoft_bot")).toEqual({ command: "help", args: "" });
    expect(parseMessengerCommand("привет")).toBeNull();
  });

  it("normalizes MAX updates", () => {
    expect(fromMaxUpdate({ update_type: "bot_started", user: { user_id: 77 }, chat_id: 5, payload: "tok" }))
      .toMatchObject({ senderKey: "77", replyTo: "77", isPrivate: true, startPayload: "tok" });
    expect(fromMaxUpdate({
      update_type: "message_created",
      message: { sender: { user_id: 77 }, recipient: { chat_id: 9, chat_type: "chat" }, body: { text: "встреча" } },
    })).toMatchObject({ senderKey: "77", replyTo: "77", isPrivate: false, text: "встреча" });
    expect(fromMaxUpdate({
      update_type: "message_created",
      message: { sender: { user_id: 1, is_bot: true }, recipient: { chat_type: "dialog" }, body: { text: "x" } },
    })).toBeNull();
  });

  it("normalizes VK message_new events", () => {
    expect(fromVkEvent({ type: "message_new", object: { message: { from_id: 10, peer_id: 10, text: "", ref: "tok" } } }))
      .toMatchObject({ senderKey: "10", replyTo: "10", isPrivate: true, startPayload: "tok" });
    expect(fromVkEvent({ type: "message_new", object: { message: { from_id: 10, peer_id: 2000000001, text: "встреча", ref: "tok" } } }))
      .toMatchObject({ replyTo: "2000000001", isPrivate: false, startPayload: undefined });
    expect(fromVkEvent({ type: "message_new", object: { message: { from_id: -5, peer_id: 10, text: "x" } } })).toBeNull();
    expect(fromVkEvent({ type: "wall_post_new" })).toBeNull();
  });

  it("links an account by the start token and creates meetings", async () => {
    for (const platform of ["max", "vk"] as const) {
      const client = new MockMessengerClient(platform);
      const token = await createMessengerLinkToken(db, platform, user.id, NOW);
      const msg = { senderKey: "100", replyTo: "100", text: "", isPrivate: true };

      expect(messengerStartUrl(platform, "chusoft", token)).toBe(
        platform === "max" ? `https://max.ru/chusoft?start=${token}` : `https://vk.me/chusoft?ref=${token}`,
      );
      await handleMessengerMessage(db, client, config, { ...msg, text: "встреча" }, NOW);
      expect(client.sent[0].text).toContain("Сначала привяжите аккаунт");

      await handleMessengerMessage(db, client, config, { ...msg, startPayload: token }, NOW);
      expect(client.sent[0].text).toContain("Аккаунт привязан");
      expect(await getMessengerLink(db, platform, user.id)).toMatchObject({ chatKey: "100" });
      // токен одноразовый
      await handleMessengerMessage(db, client, config, { ...msg, startPayload: token }, NOW);
      expect(client.sent[0].text).toContain("устарела");

      await handleMessengerMessage(db, client, config, { ...msg, text: "встреча planerka" }, NOW);
      expect(client.sent[0].text).toContain("https://meet.chusoft.ru/planerka");
      expect(client.sent[0].buttons?.[0][0]).toEqual({ text: "Войти организатором", url: "https://my.chusoft.ru/meet/planerka" });

      await handleMessengerMessage(db, client, config, { ...msg, text: "отвязать" }, NOW);
      expect(await getMessengerLink(db, platform, user.id)).toBeNull();
    }
  });

  it("sends messages in the MAX and VK API formats", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });

      return new Response(JSON.stringify(url.includes("vk.com") ? { response: 1 } : { message: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    const buttons = [[{ text: "Открыть", url: "https://meet.chusoft.ru/x" }]];

    await new MaxClient("max-token", fetchImpl).sendMessage({ to: "77", text: "Привет", buttons });
    expect(calls[0].url).toBe("https://platform-api2.max.ru/messages?user_id=77&disable_link_preview=true");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("max-token");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      text: "Привет",
      attachments: [{ type: "inline_keyboard", payload: { buttons: [[{ type: "link", text: "Открыть", url: "https://meet.chusoft.ru/x" }]] } }],
    });

    await new VkClient("vk-token", fetchImpl).sendMessage({ to: "10", text: "Привет", buttons });
    const params = new URLSearchParams(String(calls[1].init.body));

    expect(calls[1].url).toBe("https://api.vk.com/method/messages.send");
    expect(params.get("peer_id")).toBe("10");
    expect(params.get("v")).toBe("5.199");
    expect(Number(params.get("random_id"))).toBeGreaterThan(0);
    expect(JSON.parse(params.get("keyboard")!)).toEqual({
      inline: true,
      buttons: [[{ action: { type: "open_link", link: "https://meet.chusoft.ru/x", label: "Открыть" } }]],
    });
  });
});
