import { getConfig } from "../config";

/**
 * Минимальный клиент Telegram Bot API: отправка сообщений и настройка вебхука.
 * Без токена (разработка) используется заглушка — сообщения видны в симуляторе /dev/telegram.
 */
export interface InlineButton {
  text: string;
  url: string;
}

export interface OutgoingMessage {
  chatId: number;
  text: string;
  buttons?: InlineButton[][];
}

export interface TelegramClient {
  readonly kind: "http" | "mock";
  sendMessage(message: OutgoingMessage): Promise<void>;
}

export class HttpTelegramClient implements TelegramClient {
  readonly kind = "http" as const;

  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call(method: string, payload: Record<string, unknown>): Promise<unknown> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };

    if (!res.ok || !data.ok) {
      // Токен в URL, поэтому в ошибку его не включаем.
      throw new Error(`Telegram ${method}: ${res.status} ${data.description ?? ""}`.trim());
    }

    return data.result;
  }

  async sendMessage({ buttons, chatId, text }: OutgoingMessage): Promise<void> {
    await this.call("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });
  }
}

export class MockTelegramClient implements TelegramClient {
  readonly kind = "mock" as const;
  readonly sent: (OutgoingMessage & { at: Date })[] = [];

  async sendMessage(message: OutgoingMessage): Promise<void> {
    this.sent.unshift({ ...message, at: new Date() });
    this.sent.splice(100);
  }
}

const globalForTelegram = globalThis as unknown as { chusoftTelegram?: TelegramClient };

export function getTelegram(): TelegramClient {
  if (!globalForTelegram.chusoftTelegram) {
    const config = getConfig();

    if (config.telegramBotToken) {
      globalForTelegram.chusoftTelegram = new HttpTelegramClient(config.telegramBotToken);
    } else if (config.isProduction) {
      throw new Error("TELEGRAM_BOT_TOKEN не задан");
    } else {
      globalForTelegram.chusoftTelegram = new MockTelegramClient();
    }
  }

  return globalForTelegram.chusoftTelegram;
}

/** Экранирование для parse_mode=HTML. */
export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
