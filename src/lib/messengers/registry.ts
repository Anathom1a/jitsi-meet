import { getConfig } from "../config";

import { MaxClient, type MessengerClient, type MessengerPlatform, MockMessengerClient, VkClient } from "./clients";

const globalForMessengers = globalThis as unknown as { chusoftMessengers?: Partial<Record<MessengerPlatform, MessengerClient>> };

/** Бот подключён на сервере: есть токен и имя для ссылки привязки. */
export function messengerConfigured(platform: MessengerPlatform): boolean {
  const config = getConfig();

  return platform === "max"
    ? Boolean(config.maxBotToken && config.maxBotUsername)
    : Boolean(config.vkGroupToken && config.vkGroupScreenName);
}

/** Имя бота для ссылки привязки: MAX — имя бота, VK — короткое имя сообщества. */
export function messengerBotName(platform: MessengerPlatform): string {
  const config = getConfig();

  return platform === "max" ? config.maxBotUsername : config.vkGroupScreenName;
}

/** Клиент бота. Без токена в разработке — заглушка (сообщения в памяти). */
export function getMessengerClient(platform: MessengerPlatform): MessengerClient | null {
  const cache = (globalForMessengers.chusoftMessengers ??= {});

  if (!cache[platform]) {
    const config = getConfig();
    const token = platform === "max" ? config.maxBotToken : config.vkGroupToken;

    if (token) {
      cache[platform] = platform === "max" ? new MaxClient(token) : new VkClient(token);
    } else if (!config.isProduction) {
      cache[platform] = new MockMessengerClient(platform);
    } else {
      return null;
    }
  }

  return cache[platform] ?? null;
}
