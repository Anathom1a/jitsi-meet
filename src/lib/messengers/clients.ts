import { randomInt } from "node:crypto";

/**
 * Клиенты ботов MAX и VK: только отправка сообщения с кнопками-ссылками.
 *
 * MAX: https://dev.max.ru/docs-api — POST https://platform-api2.max.ru/messages?user_id=…, токен в заголовке
 * Authorization (без Bearer), кнопки — вложение inline_keyboard с кнопками type "link" (до 3 в ряду, текст до 128).
 * VK: Callback API сообщества — метод messages.send (peer_id, random_id, message, keyboard, v), кнопки open_link
 * в inline-клавиатуре.
 */

export type MessengerPlatform = "max" | "vk";

export interface LinkButton {
  text: string;
  url: string;
}

export interface MessengerMessage {
  /** MAX — user_id, VK — peer_id */
  to: string;
  text: string;
  buttons?: LinkButton[][];
}

export interface MessengerClient {
  readonly platform: MessengerPlatform;
  readonly kind: "http" | "mock";
  sendMessage(message: MessengerMessage): Promise<void>;
}

export const MAX_API_URL = "https://platform-api2.max.ru";
export const VK_API_URL = "https://api.vk.com/method";
export const VK_API_VERSION = "5.199";

export class MaxClient implements MessengerClient {
  readonly platform = "max" as const;
  readonly kind = "http" as const;

  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchImpl(`${MAX_API_URL}${path}`, {
      method,
      headers: { Authorization: this.token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; code?: string };

    // Часть методов отвечает 200 с success: false.
    if (!res.ok || data.success === false) {
      throw new Error(`MAX ${method} ${path.split("?")[0]}: ${res.status} ${data.code ?? ""} ${data.message ?? ""}`.trim());
    }

    return data;
  }

  async sendMessage({ to, text, buttons }: MessengerMessage): Promise<void> {
    await this.call("POST", `/messages?user_id=${encodeURIComponent(to)}&disable_link_preview=true`, {
      text: text.slice(0, 4000),
      ...(buttons?.length
        ? {
            attachments: [
              {
                type: "inline_keyboard",
                payload: { buttons: buttons.map(row => row.map(b => ({ type: "link", text: b.text.slice(0, 128), url: b.url }))) },
              },
            ],
          }
        : {}),
    });
  }
}

export class VkClient implements MessengerClient {
  readonly platform = "vk" as const;
  readonly kind = "http" as const;

  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call(method: string, params: Record<string, string>): Promise<unknown> {
    const res = await this.fetchImpl(`${VK_API_URL}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, access_token: this.token, v: VK_API_VERSION }).toString(),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as { error?: { error_code?: number; error_msg?: string }; response?: unknown };

    if (!res.ok || data.error) {
      // Токен в теле запроса, в ошибку не попадает.
      throw new Error(`VK ${method}: ${res.status} ${data.error?.error_code ?? ""} ${data.error?.error_msg ?? ""}`.trim());
    }

    return data.response;
  }

  async sendMessage({ to, text, buttons }: MessengerMessage): Promise<void> {
    await this.call("messages.send", {
      peer_id: to,
      random_id: String(randomInt(1, 2 ** 31 - 1)),
      message: text,
      dont_parse_links: "1",
      ...(buttons?.length
        ? {
            keyboard: JSON.stringify({
              inline: true,
              buttons: buttons.map(row => row.map(b => ({ action: { type: "open_link", link: b.url, label: b.text.slice(0, 40) } }))),
            }),
          }
        : {}),
    });
  }
}

export class MockMessengerClient implements MessengerClient {
  readonly kind = "mock" as const;
  readonly sent: (MessengerMessage & { at: Date })[] = [];

  constructor(readonly platform: MessengerPlatform) {}

  async sendMessage(message: MessengerMessage): Promise<void> {
    this.sent.unshift({ ...message, at: new Date() });
    this.sent.splice(100);
  }
}
