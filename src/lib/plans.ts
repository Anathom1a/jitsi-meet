/**
 * Тарифы Чусофт встречи. Цены и лимиты — черновые, поменять здесь.
 * Лимиты уходят в JWT (context.plan) и применяются модулем Prosody
 * mod_chusoft_plan_limits; функции — в context.features.
 */
export type PlanId = "free" | "pro" | "business";

/**
 * Функции, которым нужны отдельные серверы (Jibri, Jigasi + Vosk, распознавание речи и языковая модель).
 * Они сильно нагружают инфраструктуру, поэтому включаются на всём сервисе переменной MEET_SERVER_FEATURES.
 * Пока функция не включена, её нет ни в JWT, ни в описании тарифов, даже если она входит в тариф.
 */
export const SERVER_FEATURES = ["recording", "livestreaming", "transcription", "summary"] as const;
export type ServerFeature = (typeof SERVER_FEATURES)[number];

export interface PlanFeatures {
  /** Запись встреч на сервере (Jibri → S3 → кабинет) */
  recording: boolean;
  /** Трансляции в VK Видео и RuTube (Jibri в режиме RTMP) */
  livestreaming: boolean;
  /** Живые субтитры (Jigasi + Vosk) */
  transcription: boolean;
  /** ИИ-конспект по записи встречи: расшифровка и краткое содержание */
  summary: boolean;
  /** Видео 1080p и демонстрация экрана до 30 кадров/с (модуль premium-quality в chusoft-meet) */
  hd: boolean;
  /** Шумоподавление Pro на нейросети DeepFilterNet3 вместо стандартного RNNoise */
  noisePro: boolean;
  /** Режим вебинара: ведущий и спикеры в комнате, зрители на узлах visitors Jitsi (mod_chusoft_webinar) */
  webinar: boolean;
  /** Брендинг компании: логотип, фон и цвета в комнатах владельца и его команды (brandingDataUrl Jitsi) */
  branding: boolean;
  /** Сквозное шифрование (E2EE) включается само, когда организатор входит во встречу (модуль e2ee-default) */
  e2ee: boolean;
  /** Онлайн-запись клиентов: публичная страница со свободными окнами (my.chusoft.ru/book/<адрес>) */
  booking: boolean;
  /** Интеграции с Битрикс24 и amoCRM: встреча из карточки, запись и конспект в карточке */
  crm: boolean;
}

/** Пункт описания тарифа; с requires — показывается, только когда функция включена на сервере. */
export type Highlight = string | { text: string; requires: ServerFeature };

export interface Plan {
  id: PlanId;
  name: string;
  /** Цена за период, рублей. 0 — бесплатно. */
  priceRub: number;
  /** 0 — без ограничения */
  maxParticipants: number;
  /** 0 — без ограничения */
  maxDurationMin: number;
  features: PlanFeatures;
  /** Сколько дней хранится запись встречи. 0 — записи нет. */
  recordingDays: number;
  highlights: Highlight[];
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Бесплатный",
    priceRub: 0,
    maxParticipants: 10,
    maxDurationMin: 40,
    features: {
      recording: false,
      livestreaming: false,
      transcription: false,
      summary: false,
      hd: false,
      noisePro: false,
      webinar: false,
      branding: false,
      e2ee: false,
      booking: false,
      crm: false,
    },
    recordingDays: 0,
    highlights: ["До 10 участников", "Встреча до 40 минут", "Демонстрация экрана и чат"],
  },
  pro: {
    id: "pro",
    name: "Про",
    priceRub: 490,
    maxParticipants: 100,
    maxDurationMin: 0,
    features: {
      recording: true,
      livestreaming: false,
      transcription: true,
      summary: false,
      hd: true,
      noisePro: true,
      webinar: false,
      branding: false,
      e2ee: false,
      booking: true,
      crm: true,
    },
    recordingDays: 30,
    highlights: [
      "До 100 участников",
      "Без ограничения по времени",
      "Видео Full HD 1080p",
      "Шумоподавление Pro",
      "Постоянная комната",
      "Онлайн-запись клиентов",
      "Интеграция с Битрикс24 и amoCRM",
      { text: "Запись встреч, хранение 30 дней", requires: "recording" },
      { text: "Живые субтитры", requires: "transcription" },
    ],
  },
  business: {
    id: "business",
    name: "Бизнес",
    priceRub: 1490,
    maxParticipants: 200,
    maxDurationMin: 0,
    features: {
      recording: true,
      livestreaming: true,
      transcription: true,
      summary: true,
      hd: true,
      noisePro: true,
      webinar: true,
      branding: true,
      e2ee: true,
      booking: true,
      crm: true,
    },
    recordingDays: 90,
    highlights: [
      "До 200 участников",
      "Без ограничения по времени",
      "Видео Full HD 1080p",
      "Шумоподавление Pro",
      "Постоянная комната",
      "Онлайн-запись клиентов",
      "Интеграция с Битрикс24 и amoCRM",
      "Встраивание на сайт",
      "Вебинары со зрителями",
      "Брендинг компании",
      "Сквозное шифрование по умолчанию",
      { text: "Запись встреч, хранение 90 дней", requires: "recording" },
      { text: "Трансляции в VK Видео и RuTube", requires: "livestreaming" },
      { text: "Живые субтитры", requires: "transcription" },
      { text: "ИИ-конспект встречи", requires: "summary" },
    ],
  },
};

export const PLAN_ORDER: PlanId[] = ["free", "pro", "business"];

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && value in PLANS;
}

export function getPlan(id: string): Plan {
  return isPlanId(id) ? PLANS[id] : PLANS.free;
}

/** Разбирает MEET_SERVER_FEATURES: "recording,livestreaming". Неизвестные имена пропускаются. */
export function parseServerFeatures(value: string | undefined): ServerFeature[] {
  const names = (value ?? "").split(/[\s,]+/).filter(Boolean);

  return SERVER_FEATURES.filter((feature) => names.includes(feature));
}

/**
 * Функции тарифа с учётом того, что включено на сервере. Конспект строится по записи,
 * поэтому без записи его нет.
 */
export function availableFeatures(plan: Plan, enabled: readonly ServerFeature[]): PlanFeatures {
  const on = (feature: ServerFeature) => plan.features[feature] && enabled.includes(feature);

  return {
    ...plan.features,
    recording: on("recording"),
    livestreaming: on("livestreaming"),
    transcription: on("transcription"),
    summary: on("summary") && on("recording"),
  };
}

/** Описание тарифа без функций, выключенных на сервере. */
export function planHighlights(plan: Plan, enabled: readonly ServerFeature[]): string[] {
  const features = availableFeatures(plan, enabled);

  return plan.highlights.flatMap((item) => (typeof item === "string" ? [item] : features[item.requires] ? [item.text] : []));
}

export function isPaid(plan: Plan): boolean {
  return plan.priceRub > 0;
}

export function formatRub(rub: number): string {
  return `${rub.toLocaleString("ru-RU")} ₽`;
}
