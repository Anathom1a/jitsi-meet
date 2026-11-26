import type { Db } from "./db";
import { getMessengerLink } from "./messengers/bot";
import type { LinkButton, MessengerClient, MessengerPlatform } from "./messengers/clients";
import type { TelegramClient } from "./telegram/client";
import { escapeTelegramHtml } from "./telegram/client";
import { getLinkByUser } from "./telegram/linking";

/**
 * Уведомление пользователю во все привязанные мессенджеры: Telegram, MAX, VK.
 * Клиенты передаются явно (в тестах — заглушки). Ошибка одного канала не мешает остальным.
 */
export interface NotifyChannels {
  telegram?: TelegramClient | null;
  messengers?: Partial<Record<MessengerPlatform, MessengerClient | null>>;
}

export async function notifyUser(
  db: Db,
  channels: NotifyChannels,
  userId: string,
  message: { text: string; buttons?: LinkButton[][] },
): Promise<number> {
  let sent = 0;
  const telegramLink = channels.telegram ? await getLinkByUser(db, userId) : null;

  if (telegramLink && channels.telegram) {
    try {
      await channels.telegram.sendMessage({ chatId: telegramLink.chatId, text: escapeTelegramHtml(message.text), buttons: message.buttons });
      sent++;
    } catch (error) {
      console.error("telegram notify failed", userId, error);
    }
  }
  for (const platform of ["max", "vk"] as const) {
    const client = channels.messengers?.[platform];
    const link = client ? await getMessengerLink(db, platform, userId) : null;

    if (client && link) {
      try {
        await client.sendMessage({ to: link.chatKey, text: message.text, buttons: message.buttons });
        sent++;
      } catch (error) {
        console.error(`${platform} notify failed`, userId, error);
      }
    }
  }

  return sent;
}
