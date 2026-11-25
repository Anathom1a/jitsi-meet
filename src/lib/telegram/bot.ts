import type { AppConfig } from "../config";
import type { Db } from "../db";
import { generateRoomName, meetingUrl, sanitizeRoomName } from "../meet";
import { getRoomAccess, getRoomByUser } from "../personalRooms";

import { escapeTelegramHtml, type InlineButton, type TelegramClient } from "./client";
import { consumeLinkToken, getLinkByChat, unlinkTelegram } from "./linking";

/** Часть Update из Telegram Bot API, которая нужна боту. */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: "private" | "group" | "supergroup" | "channel" };
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
    text?: string;
  };
}

/** Команды для setMyCommands (латиница — требование Telegram). */
export const BOT_COMMANDS = [
  { command: "vstrecha", description: "Создать встречу: /vstrecha [название]" },
  { command: "room", description: "Моя постоянная комната" },
  { command: "help", description: "Что умеет бот" },
  { command: "unlink", description: "Отвязать аккаунт" },
];

interface Command {
  name: string;
  args: string;
}

/** Разбирает «/cmd@bot args». Команды для других ботов в группе игнорируются. */
export function parseCommand(text: string | undefined, botUsername: string): Command | null {
  const match = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec((text ?? "").trim());

  if (!match) {
    return null;
  }
  if (match[2] && botUsername && match[2].toLowerCase() !== botUsername.toLowerCase()) {
    return null;
  }

  return { name: match[1].toLowerCase(), args: (match[3] ?? "").trim() };
}

function helpText(config: AppConfig): string {
  return [
    "<b>Чусофт встреча</b> — видеовстречи по ссылке.",
    "",
    "/vstrecha — создать встречу (можно с названием: <code>/vstrecha planerka</code>)",
    "/room — ссылки на вашу постоянную комнату",
    "/unlink — отвязать аккаунт",
    "",
    `Привязать аккаунт: кабинет → «Telegram-бот» (${escapeTelegramHtml(config.appUrl)}/account).`,
  ].join("\n");
}

function meetingButtons(config: AppConfig, room: string): InlineButton[][] {
  return [
    [ { text: "Войти организатором", url: `${config.appUrl}/meet/${room}` } ],
    [ { text: "Ссылка для участников", url: meetingUrl(config, room) } ],
  ];
}

/**
 * Обрабатывает обновление от Telegram. Ссылка «Войти организатором» ведёт в кабинет
 * (нужен вход), поэтому пересланное сообщение не даёт чужим прав модератора.
 */
export async function handleUpdate(
  db: Db,
  telegram: TelegramClient,
  config: AppConfig,
  update: TelegramUpdate,
  now = new Date(),
): Promise<void> {
  const message = update.message;

  if (!message?.text || !message.from || message.from.is_bot) {
    return;
  }
  const command = parseCommand(message.text, config.telegramBotUsername);

  if (!command) {
    if (message.chat.type === "private") {
      await telegram.sendMessage({ chatId: message.chat.id, text: helpText(config) });
    }

    return;
  }
  const chatId = message.chat.id;
  const reply = (text: string, buttons?: InlineButton[][]) => telegram.sendMessage({ chatId, text, buttons });
  const isPrivate = message.chat.type === "private";

  switch (command.name) {
  case "start": {
    if (command.args && isPrivate) {
      const result = await consumeLinkToken(
        db,
        command.args,
        { chatId: message.from.id, username: message.from.username },
        now,
      );

      await reply(
        result.linked
          ? "Аккаунт привязан. Создайте встречу командой /vstrecha — пришлю ссылки для вас и участников."
          : "Ссылка привязки устарела или уже использована. Откройте кабинет → «Telegram-бот» и нажмите «Подключить» ещё раз.",
      );

      return;
    }
    await reply(helpText(config));

    return;
  }
  case "help":
    await reply(helpText(config));

    return;

  case "unlink": {
    const link = await getLinkByChat(db, message.from.id);

    if (link) {
      await unlinkTelegram(db, link.userId);
    }
    await reply(link ? "Аккаунт отвязан." : "Аккаунт не был привязан.");

    return;
  }
  case "vstrecha":
  case "meet": {
    const link = await getLinkByChat(db, message.from.id);

    if (!link) {
      await reply(
        `Сначала привяжите аккаунт Чусофт встречи: кабинет → «Telegram-бот» (${escapeTelegramHtml(config.appUrl)}/account).`,
      );

      return;
    }
    const room = command.args ? sanitizeRoomName(command.args) : generateRoomName();

    if (!room) {
      await reply("Название: латиница, цифры и дефис, от 3 до 64 символов. Например: <code>/vstrecha planerka</code>");

      return;
    }
    const access = await getRoomAccess(db, room, link.userId);

    if (access.role === "guest") {
      await reply("Это постоянная комната другого пользователя. Выберите другое название.");

      return;
    }
    await reply(
      [
        `<b>Встреча «${escapeTelegramHtml(room)}»</b>`,
        `Ссылка для участников: ${escapeTelegramHtml(meetingUrl(config, room))}`,
        "Вы входите организатором по кнопке ниже.",
      ].join("\n"),
      meetingButtons(config, room),
    );

    return;
  }
  case "room": {
    const link = await getLinkByChat(db, message.from.id);
    const personal = link ? await getRoomByUser(db, link.userId) : null;

    if (!personal) {
      await reply(
        link
          ? `Постоянной комнаты нет. Закрепите адрес в кабинете (${escapeTelegramHtml(config.appUrl)}/account), тарифы «Про» и «Бизнес».`
          : "Сначала привяжите аккаунт: кабинет → «Telegram-бот».",
      );

      return;
    }
    await reply(
      `<b>Ваша комната</b>\nСсылка для участников: ${escapeTelegramHtml(meetingUrl(config, personal.name))}`,
      meetingButtons(config, personal.name),
    );

    return;
  }
  default:
    if (isPrivate) {
      await reply(helpText(config));
    }
  }
}
