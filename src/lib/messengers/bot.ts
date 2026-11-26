import { randomBytes } from "node:crypto";

import type { AppConfig } from "../config";
import type { Db } from "../db";
import { generateRoomName, meetingUrl, sanitizeRoomName } from "../meet";
import { getRoomAccess, getRoomByUser } from "../personalRooms";
import { hashToken } from "../users";

import type { LinkButton, MessengerClient, MessengerPlatform } from "./clients";

/**
 * Боты Чусофт встречи в MAX и VK — то же, что Telegram-бот: создать встречу, ссылка на постоянную
 * комнату, привязка аккаунта по одноразовой ссылке из кабинета. Команды понимаются со слешем и словами:
 * «/vstrecha planerka», «встреча planerka», «комната», «помощь», «отвязать».
 */

export const MESSENGER_LINK_TTL_MIN = 10;

export const PLATFORM_NAMES: Record<MessengerPlatform, string> = { max: "MAX", vk: "VK" };

export interface MessengerLink {
  userId: string;
  chatKey: string;
  username: string | null;
}

/** Входящее сообщение, приведённое к общему виду. */
export interface IncomingMessage {
  /** Кто пишет: MAX — user_id, VK — from_id */
  senderKey: string;
  /** Куда отвечать: MAX — user_id (из группы — в личку), VK — peer_id */
  replyTo: string;
  text: string;
  /** Личный диалог с ботом (в группах бот отвечает только на команды) */
  isPrivate: boolean;
  /** Параметр запуска по ссылке привязки: MAX — payload bot_started, VK — ref */
  startPayload?: string;
  username?: string;
}

export async function createMessengerLinkToken(db: Db, platform: MessengerPlatform, userId: string, now = new Date()): Promise<string> {
  const token = randomBytes(24).toString("base64url");

  await db.query(
    "UPDATE messenger_link_tokens SET used_at = $3 WHERE platform = $1 AND user_id = $2 AND used_at IS NULL",
    [platform, userId, now],
  );
  await db.query(
    "INSERT INTO messenger_link_tokens (token_hash, platform, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)",
    [hashToken(token), platform, userId, new Date(now.getTime() + MESSENGER_LINK_TTL_MIN * 60_000), now],
  );

  return token;
}

/** Ссылка, которая открывает бота с токеном привязки. */
export function messengerStartUrl(platform: MessengerPlatform, botName: string, token: string): string {
  return platform === "max" ? `https://max.ru/${botName}?start=${token}` : `https://vk.me/${botName}?ref=${token}`;
}

async function consumeToken(db: Db, platform: MessengerPlatform, token: string, msg: IncomingMessage, now: Date): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
    return false;
  }
  const rows = await db.query<{ userId: string }>(
    `UPDATE messenger_link_tokens SET used_at = $3
      WHERE token_hash = $1 AND platform = $2 AND used_at IS NULL AND expires_at > $3
      RETURNING user_id::text AS "userId"`,
    [hashToken(token), platform, now],
  );
  const userId = rows[0]?.userId;

  if (!userId) {
    return false;
  }
  await db.query("DELETE FROM messenger_links WHERE platform = $1 AND (chat_key = $2 OR user_id = $3)", [platform, msg.senderKey, userId]);
  await db.query(
    "INSERT INTO messenger_links (platform, user_id, chat_key, username, linked_at) VALUES ($1, $2, $3, $4, $5)",
    [platform, userId, msg.senderKey, msg.username ?? null, now],
  );

  return true;
}

export async function getMessengerLink(db: Db, platform: MessengerPlatform, userId: string): Promise<MessengerLink | null> {
  const rows = await db.query<MessengerLink>(
    `SELECT user_id::text AS "userId", chat_key AS "chatKey", username FROM messenger_links WHERE platform = $1 AND user_id = $2`,
    [platform, userId],
  );

  return rows[0] ?? null;
}

async function linkBySender(db: Db, platform: MessengerPlatform, senderKey: string): Promise<MessengerLink | null> {
  const rows = await db.query<MessengerLink>(
    `SELECT user_id::text AS "userId", chat_key AS "chatKey", username FROM messenger_links WHERE platform = $1 AND chat_key = $2`,
    [platform, senderKey],
  );

  return rows[0] ?? null;
}

export async function unlinkMessenger(db: Db, platform: MessengerPlatform, userId: string): Promise<void> {
  await db.query("DELETE FROM messenger_links WHERE platform = $1 AND user_id = $2", [platform, userId]);
}

const COMMANDS: Record<string, "meet" | "room" | "help" | "unlink" | "start"> = {
  vstrecha: "meet",
  meet: "meet",
  "встреча": "meet",
  "создать": "meet",
  room: "room",
  "комната": "room",
  help: "help",
  "помощь": "help",
  "начать": "help",
  unlink: "unlink",
  "отвязать": "unlink",
  start: "start",
};

/** «/vstrecha planerka», «Встреча planerka», «[club1|@bot] встреча» → команда и аргумент. */
export function parseMessengerCommand(text: string): { command: (typeof COMMANDS)[string]; args: string } | null {
  const cleaned = text.trim().replace(/^\[(?:club|public)\d+\|[^\]]*\][,\s]*/i, "");
  const match = /^\/?([A-Za-zА-Яа-яЁё_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(cleaned);
  const command = match ? COMMANDS[match[1].toLowerCase()] : undefined;

  return command ? { command, args: (match![2] ?? "").trim() } : null;
}

function helpText(config: AppConfig, platform: MessengerPlatform): string {
  return [
    "Чусофт встреча — видеовстречи по ссылке.",
    "",
    "«встреча» — создать встречу (можно с названием: «встреча planerka»)",
    "«комната» — ссылки на вашу постоянную комнату",
    "«отвязать» — отвязать аккаунт",
    "",
    `Привязать аккаунт: кабинет → «Бот в ${PLATFORM_NAMES[platform]}» (${config.appUrl}/account).`,
  ].join("\n");
}

function meetingButtons(config: AppConfig, room: string): LinkButton[][] {
  return [
    [ { text: "Войти организатором", url: `${config.appUrl}/meet/${room}` } ],
    [ { text: "Ссылка для участников", url: meetingUrl(config, room) } ],
  ];
}

/**
 * Обрабатывает сообщение. Кнопка «Войти организатором» ведёт в кабинет (нужен вход), поэтому пересланное
 * сообщение не даёт чужим прав модератора.
 */
export async function handleMessengerMessage(
  db: Db,
  client: MessengerClient,
  config: AppConfig,
  msg: IncomingMessage,
  now = new Date(),
): Promise<void> {
  const platform = client.platform;
  const reply = (text: string, buttons?: LinkButton[][]) => client.sendMessage({ to: msg.replyTo, text, buttons });

  if (msg.startPayload && msg.isPrivate) {
    const linked = await consumeToken(db, platform, msg.startPayload, msg, now);

    await reply(
      linked
        ? "Аккаунт привязан. Напишите «встреча» — пришлю ссылки для вас и участников."
        : `Ссылка привязки устарела или уже использована. Откройте кабинет → «Бот в ${PLATFORM_NAMES[platform]}» и нажмите «Подключить» ещё раз.`,
    );

    return;
  }
  const parsed = parseMessengerCommand(msg.text);

  if (!parsed) {
    if (msg.isPrivate) {
      await reply(helpText(config, platform));
    }

    return;
  }
  switch (parsed.command) {
  case "start":
  case "help":
    await reply(helpText(config, platform));

    return;

  case "unlink": {
    const link = await linkBySender(db, platform, msg.senderKey);

    if (link) {
      await unlinkMessenger(db, platform, link.userId);
    }
    await reply(link ? "Аккаунт отвязан." : "Аккаунт не был привязан.");

    return;
  }
  case "meet": {
    const link = await linkBySender(db, platform, msg.senderKey);

    if (!link) {
      await reply(`Сначала привяжите аккаунт Чусофт встречи: кабинет → «Бот в ${PLATFORM_NAMES[platform]}» (${config.appUrl}/account).`);

      return;
    }
    const room = parsed.args ? sanitizeRoomName(parsed.args) : generateRoomName();

    if (!room) {
      await reply("Название: латиница, цифры и дефис, от 3 до 64 символов. Например: «встреча planerka».");

      return;
    }
    if ((await getRoomAccess(db, room, link.userId)).role === "guest") {
      await reply("Это постоянная комната другого пользователя. Выберите другое название.");

      return;
    }
    await reply(
      `Встреча «${room}»\nСсылка для участников: ${meetingUrl(config, room)}\nВы входите организатором по кнопке ниже.`,
      meetingButtons(config, room),
    );

    return;
  }
  case "room": {
    const link = await linkBySender(db, platform, msg.senderKey);
    const personal = link ? await getRoomByUser(db, link.userId) : null;

    if (!personal) {
      await reply(
        link
          ? `Постоянной комнаты нет. Закрепите адрес в кабинете (${config.appUrl}/account), тарифы «Про» и «Бизнес».`
          : `Сначала привяжите аккаунт: кабинет → «Бот в ${PLATFORM_NAMES[platform]}».`,
      );

      return;
    }
    await reply(`Ваша комната\nСсылка для участников: ${meetingUrl(config, personal.name)}`, meetingButtons(config, personal.name));
  }
  }
}

// ---------- разбор входящих обновлений ----------

/** Обновление MAX (webhook): message_created и bot_started. */
export interface MaxUpdate {
  update_type: string;
  timestamp?: number;
  message?: {
    sender?: { user_id?: number; is_bot?: boolean; username?: string | null; name?: string };
    recipient?: { chat_id?: number | null; chat_type?: string; user_id?: number };
    body?: { text?: string | null };
  };
  chat_id?: number;
  user?: { user_id?: number; username?: string | null };
  payload?: string | null;
}

export function fromMaxUpdate(update: MaxUpdate): IncomingMessage | null {
  if (update.update_type === "bot_started" && update.user?.user_id) {
    const id = String(update.user.user_id);

    return { senderKey: id, replyTo: id, text: "", isPrivate: true, startPayload: update.payload ?? undefined,
      username: update.user.username ?? undefined };
  }
  const m = update.message;

  if (update.update_type !== "message_created" || !m?.sender?.user_id || m.sender.is_bot || !m.body?.text) {
    return null;
  }
  const isPrivate = m.recipient?.chat_type === "dialog";
  const senderKey = String(m.sender.user_id);
  // /start <payload> в личке — тоже привязка (если клиент не прислал bot_started).
  const start = isPrivate ? /^\/start\s+([A-Za-z0-9_-]{32})$/.exec(m.body.text.trim()) : null;

  return {
    senderKey,
    // В группе ответ уходит в личку отправителю: send по user_id.
    replyTo: senderKey,
    text: m.body.text,
    isPrivate,
    startPayload: start?.[1],
    username: m.sender.username ?? undefined,
  };
}

/** Событие VK Callback API message_new. */
export interface VkMessageNew {
  type: string;
  group_id?: number;
  secret?: string;
  object?: { message?: { from_id?: number; peer_id?: number; text?: string; ref?: string; ref_source?: string } };
}

export function fromVkEvent(event: VkMessageNew): IncomingMessage | null {
  const m = event.object?.message;

  if (event.type !== "message_new" || !m?.from_id || m.from_id < 0 || !m.peer_id) {
    return null;
  }
  // peer_id беседы — 2000000000 + id; личный диалог — id пользователя.
  const isPrivate = m.peer_id === m.from_id;

  return {
    senderKey: String(m.from_id),
    // В беседе отвечаем туда же, как Telegram-бот в группе.
    replyTo: String(m.peer_id),
    text: m.text ?? "",
    isPrivate,
    startPayload: isPrivate && m.ref ? m.ref : undefined,
  };
}
