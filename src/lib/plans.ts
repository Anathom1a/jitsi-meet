/**
 * Тарифы Чусофт встречи. Цены и лимиты — черновые, поменять здесь.
 * Лимиты уходят в JWT (context.plan) и применяются модулем Prosody
 * mod_chusoft_plan_limits; функции — в context.features.
 */
export type PlanId = "free" | "pro" | "business";

export interface PlanFeatures {
  recording: boolean;
  livestreaming: boolean;
  transcription: boolean;
  /** Видео 1080p и демонстрация экрана до 30 кадров/с (модуль premium-quality в chusoft-meet) */
  hd: boolean;
  /** Шумоподавление Pro на нейросети DeepFilterNet3 вместо стандартного RNNoise */
  noisePro: boolean;
  /** Режим вебинара: ведущий и спикеры в комнате, зрители на узлах visitors Jitsi (mod_chusoft_webinar) */
  webinar: boolean;
  /** Брендинг компании: логотип, фон и цвета в комнатах владельца и его команды (brandingDataUrl Jitsi) */
  branding: boolean;
}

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
  highlights: string[];
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Бесплатный",
    priceRub: 0,
    maxParticipants: 10,
    maxDurationMin: 40,
    features: { recording: false, livestreaming: false, transcription: false, hd: false, noisePro: false, webinar: false, branding: false },
    highlights: ["До 10 участников", "Встреча до 40 минут", "Демонстрация экрана и чат"],
  },
  pro: {
    id: "pro",
    name: "Про",
    priceRub: 490,
    maxParticipants: 100,
    maxDurationMin: 0,
    features: { recording: true, livestreaming: false, transcription: false, hd: true, noisePro: true, webinar: false, branding: false },
    highlights: ["До 100 участников", "Без ограничения по времени", "Видео Full HD 1080p", "Шумоподавление Pro", "Постоянная комната", "Запись встреч"],
  },
  business: {
    id: "business",
    name: "Бизнес",
    priceRub: 1490,
    maxParticipants: 200,
    maxDurationMin: 0,
    features: { recording: true, livestreaming: true, transcription: false, hd: true, noisePro: true, webinar: true, branding: true },
    highlights: ["До 200 участников", "Без ограничения по времени", "Видео Full HD 1080p", "Шумоподавление Pro", "Постоянная комната", "Встраивание на сайт", "Вебинары со зрителями", "Брендинг компании", "Запись и трансляции"],
  },
};

export const PLAN_ORDER: PlanId[] = ["free", "pro", "business"];

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && value in PLANS;
}

export function getPlan(id: string): Plan {
  return isPlanId(id) ? PLANS[id] : PLANS.free;
}

export function isPaid(plan: Plan): boolean {
  return plan.priceRub > 0;
}

export function formatRub(rub: number): string {
  return `${rub.toLocaleString("ru-RU")} ₽`;
}
