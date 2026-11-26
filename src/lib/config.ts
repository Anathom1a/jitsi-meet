import { parseServerFeatures, type ServerFeature } from "./plans";

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface AiApiConfig {
  /** Базовый адрес OpenAI-совместимого API, например https://llm.api.cloud.yandex.net/v1 */
  url: string;
  apiKey: string;
  model: string;
}

/**
 * Настройки из переменных окружения. Читаются при каждом вызове,
 * чтобы тесты могли подменять окружение.
 */
export interface AppConfig {
  /** Публичный адрес кабинета, например https://my.chusoft.ru */
  appUrl: string;
  /** Адрес Чусофт встречи (Jitsi), например https://meet.chusoft.ru */
  meetUrl: string;
  /** XMPP-домен Jitsi, попадает в claim `sub` токена */
  meetDomain: string;
  /** Должен совпадать с JWT_APP_ID в docker-jitsi-meet */
  jwtAppId: string;
  /** Должен совпадать с JWT_APP_SECRET в docker-jitsi-meet */
  jwtAppSecret: string;
  /** Срок жизни токена встречи, секунд */
  meetTokenTtlSec: number;
  /** postgres://... — продакшен. Пусто — встроенный PGlite. */
  databaseUrl: string;
  /** Каталог PGlite или memory:// */
  pgliteDir: string;
  yookassaShopId: string;
  yookassaSecretKey: string;
  /** Код ставки НДС для чека 54-ФЗ: 1 — без НДС (УСН). Уточнить у бухгалтера. */
  yookassaVatCode: number;
  /** Секрет для POST /api/cron/renew */
  cronSecret: string;
  /** Токен бота от @BotFather. Пусто — в разработке бот работает через симулятор /dev/telegram. */
  telegramBotToken: string;
  /** Имя бота без @, для ссылок t.me/<имя>. */
  telegramBotUsername: string;
  /** Секрет вебхука: Telegram присылает его в X-Telegram-Bot-Api-Secret-Token. */
  telegramWebhookSecret: string;
  /** Бот MAX (dev.max.ru): токен, имя бота для ссылки max.ru/<имя>?start=…, секрет вебхука (X-Max-Bot-Api-Secret). */
  maxBotToken: string;
  maxBotUsername: string;
  maxWebhookSecret: string;
  /** Бот сообщества VK (Callback API): ключ доступа сообщества, короткое имя для vk.me/<имя>, строка подтверждения и секрет. */
  vkGroupToken: string;
  vkGroupScreenName: string;
  vkGroupId: number;
  vkConfirmationCode: string;
  vkCallbackSecret: string;
  /** Секрет, с которым Prosody (mod_chusoft_events) присылает события встреч. */
  meetEventsSecret: string;
  /** Адрес mod_chusoft_lobby_http для кнопки «Пустить», например http://xmpp.meet.jitsi:5280/chusoft-lobby/approve */
  meetLobbyUrl: string;
  /**
   * Функции с отдельными серверами, включённые на сервисе (MEET_SERVER_FEATURES). По умолчанию — ни одной:
   * запись, трансляции, субтитры и ИИ-конспект сильно нагружают серверы.
   */
  serverFeatures: ServerFeature[];
  /** Секрет, с которым сервер записи (Jibri, chusoft/recorder) сообщает о готовой записи. */
  recordingsSecret: string;
  /**
   * Ключ шифрования секретов пользователей в базе (ключи ЮKassa организаторов, токены CRM): 32 байта в hex или base64.
   * Без него функции, которым нужны такие секреты, недоступны.
   */
  dataEncryptionKey: string;
  /** S3-совместимое хранилище записей в РФ (Yandex Object Storage, Selectel). */
  s3: S3Config;
  /** Распознавание речи: OpenAI-совместимый POST {url}/audio/transcriptions (faster-whisper, speaches и т. п.). */
  transcribe: AiApiConfig;
  /** Конспект: OpenAI-совместимый POST {url}/chat/completions (например, YandexGPT). */
  summarize: AiApiConfig;
  /** SMTP для писем. Пусто — письма в тестовый ящик /dev/mail (только разработка). */
  smtpHost: string;
  smtpPort: number;
  /** true — TLS сразу (порт 465), false — STARTTLS (порт 587) */
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  /** Отправитель, например "Чусофт встреча <noreply@chusoft.ru>" */
  mailFrom: string;
  /** Ссылка на оферту, показывается при оплате */
  termsUrl: string;
  privacyUrl: string;
  /** Согласие на обработку персональных данных (галочка при регистрации) */
  consentUrl: string;
  /** Длина оплаченного периода, дней */
  periodDays: number;
  /** Сколько дней тариф сохраняется после неудачного автосписания */
  graceDays: number;
  /**
   * Приложение стоит за nginx, который выставляет X-Real-IP. Только тогда IP клиента
   * берётся из заголовка: иначе его можно подделать.
   */
  trustProxy: boolean;
  isProduction: boolean;
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function getConfig(): AppConfig {
  const env = process.env;

  return {
    appUrl: (env.APP_URL ?? "http://localhost:3000").replace(/\/$/, ""),
    meetUrl: (env.MEET_URL ?? "https://meet.chusoft.ru").replace(/\/$/, ""),
    meetDomain: env.MEET_DOMAIN ?? "meet.chusoft.ru",
    jwtAppId: env.JWT_APP_ID ?? "chusoft-meet",
    jwtAppSecret: env.JWT_APP_SECRET ?? "",
    meetTokenTtlSec: num(env.MEET_TOKEN_TTL_SEC, 24 * 60 * 60),
    databaseUrl: env.DATABASE_URL ?? "",
    pgliteDir: env.PGLITE_DIR ?? "./data/pglite",
    yookassaShopId: env.YOOKASSA_SHOP_ID ?? "",
    yookassaSecretKey: env.YOOKASSA_SECRET_KEY ?? "",
    yookassaVatCode: num(env.YOOKASSA_VAT_CODE, 1),
    cronSecret: env.CRON_SECRET ?? "",
    telegramBotToken: env.TELEGRAM_BOT_TOKEN ?? "",
    telegramBotUsername: (env.TELEGRAM_BOT_USERNAME ?? "").replace(/^@/, ""),
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET ?? "",
    maxBotToken: env.MAX_BOT_TOKEN ?? "",
    maxBotUsername: (env.MAX_BOT_USERNAME ?? "").replace(/^@/, ""),
    maxWebhookSecret: env.MAX_WEBHOOK_SECRET ?? "",
    vkGroupToken: env.VK_GROUP_TOKEN ?? "",
    vkGroupScreenName: env.VK_GROUP_SCREEN_NAME ?? "",
    vkGroupId: Number(env.VK_GROUP_ID ?? 0) || 0,
    vkConfirmationCode: env.VK_CONFIRMATION_CODE ?? "",
    vkCallbackSecret: env.VK_CALLBACK_SECRET ?? "",
    meetEventsSecret: env.MEET_EVENTS_SECRET ?? "",
    meetLobbyUrl: env.MEET_LOBBY_URL ?? "",
    serverFeatures: parseServerFeatures(env.MEET_SERVER_FEATURES),
    recordingsSecret: env.RECORDINGS_SECRET ?? "",
    dataEncryptionKey: env.DATA_ENCRYPTION_KEY ?? "",
    s3: {
      endpoint: (env.S3_ENDPOINT || "https://storage.yandexcloud.net").replace(/\/$/, ""),
      region: env.S3_REGION || "ru-central1",
      bucket: env.S3_BUCKET ?? "",
      accessKeyId: env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "",
    },
    transcribe: {
      url: (env.TRANSCRIBE_API_URL ?? "").replace(/\/$/, ""),
      apiKey: env.TRANSCRIBE_API_KEY ?? "",
      model: env.TRANSCRIBE_MODEL || "whisper-1",
    },
    summarize: {
      url: (env.SUMMARY_API_URL ?? "").replace(/\/$/, ""),
      apiKey: env.SUMMARY_API_KEY ?? "",
      model: env.SUMMARY_MODEL ?? "",
    },
    smtpHost: env.SMTP_HOST ?? "",
    smtpPort: num(env.SMTP_PORT, 465),
    smtpSecure: (env.SMTP_SECURE ?? "true") !== "false",
    smtpUser: env.SMTP_USER ?? "",
    smtpPass: env.SMTP_PASS ?? "",
    mailFrom: env.MAIL_FROM ?? "Чусофт встреча <noreply@chusoft.ru>",
    // Общие документы ЧуСофт на chusoft.ru.
    termsUrl: env.TERMS_URL || "https://chusoft.ru/dokumenty/oferta",
    privacyUrl: env.PRIVACY_URL || "https://chusoft.ru/dokumenty/politika",
    consentUrl: env.CONSENT_URL || "https://chusoft.ru/dokumenty/soglasie",
    periodDays: num(env.PERIOD_DAYS, 30),
    graceDays: num(env.GRACE_DAYS, 3),
    trustProxy: env.TRUST_PROXY === "1" || env.TRUST_PROXY === "true",
    isProduction: env.NODE_ENV === "production",
  };
}
