import { SignJWT } from "jose";
import { randomBytes } from "node:crypto";

import type { AppConfig } from "./config";
import { availableFeatures, type Plan } from "./plans";
import type { User } from "./users";

/**
 * Имя комнаты Jitsi: латиница в нижнем регистре, цифры и дефис, 3–64 символа.
 * Возвращает null, если из ввода не получается корректное имя.
 */
export function sanitizeRoomName(input: string): string | null {
  const room = input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  return room.length >= 3 && room.length <= 64 ? room : null;
}

const WORDS = ["vstrecha", "sozvon", "planerka", "obsuzhdenie", "razgovor"];

export function generateRoomName(): string {
  const word = WORDS[randomBytes(1)[0] % WORDS.length];
  const suffix = randomBytes(6).toString("hex");

  return `${word}-${suffix.slice(0, 4)}-${suffix.slice(4, 8)}-${suffix.slice(8)}`;
}

function flag(value: boolean): "true" | "false" {
  return value ? "true" : "false";
}

/**
 * JWT организатора для Jitsi: формат из chusoft-meet/chusoft/deploy/README.md.
 * Подписывается общим секретом JWT_APP_SECRET (HS256).
 */
export async function createMeetToken(
  config: AppConfig,
  input: {
    /** Пользователь кабинета или участник встраивания (без аккаунта). */
    user: Pick<User, "id" | "name"> & { email?: string };
    plan: Plan;
    room: string;
    now?: Date;
    /** false — участник без прав модератора (гостевой токен встраивания). По умолчанию true. */
    moderator?: boolean;
    /** Срок жизни токена, секунд. По умолчанию MEET_TOKEN_TTL_SEC. */
    ttlSec?: number;
    /** Настройки постоянной комнаты владельца: применяет Prosody (mod_chusoft_plan_limits). */
    personalRoom?: { lobby: boolean; password: string | null };
    /** Роль в вебинаре: host и speaker пускают в основную комнату vebinar-*, viewer — билет платного вебинара (mod_chusoft_webinar). */
    webinarRole?: "host" | "speaker" | "viewer";
    /** Фирменный виртуальный фон компании: включается сам (react/features/company-background в chusoft-meet). */
    companyBackground?: string | null;
    /** Организатор сохраняет историю чата (mod_chusoft_events собирает её и сообщает участникам). */
    chatHistory?: boolean;
  },
): Promise<string> {
  if (!config.jwtAppSecret) {
    throw new Error("JWT_APP_SECRET не задан");
  }
  const now = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const { plan, user } = input;
  // Запись, трансляции и субтитры уходят в токен, только если они включены на сервере (MEET_SERVER_FEATURES).
  const features = availableFeatures(plan, config.serverFeatures);

  return new SignJWT({
    room: input.room,
    context: {
      user: {
        id: user.id,
        name: user.name,
        ...(user.email ? { email: user.email } : {}),
        moderator: flag(input.moderator ?? true),
      },
      features: {
        recording: flag(features.recording),
        livestreaming: flag(features.livestreaming),
        transcription: flag(features.transcription),
        hd: flag(features.hd),
        "noise-pro": flag(features.noisePro),
        webinar: flag(features.webinar),
        e2ee: flag(features.e2ee),
        "chat-history": flag(input.chatHistory ?? false),
      },
      plan: {
        name: plan.id,
        max_participants: plan.maxParticipants,
        max_duration_min: plan.maxDurationMin,
      },
      ...(input.personalRoom
        ? {
            chusoft_room: {
              lobby: input.personalRoom.lobby,
              ...(input.personalRoom.password ? { password: input.personalRoom.password } : {}),
            },
          }
        : {}),
      ...(input.webinarRole ? { chusoft_webinar: { role: input.webinarRole } } : {}),
      ...(input.companyBackground ? { chusoft_background: { url: input.companyBackground } } : {}),
    },
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(config.jwtAppId)
    .setAudience(config.jwtAppId)
    .setSubject(config.meetDomain)
    .setIssuedAt(now)
    .setNotBefore(now - 60)
    .setExpirationTime(now + (input.ttlSec ?? config.meetTokenTtlSec))
    .sign(new TextEncoder().encode(config.jwtAppSecret));
}

export function meetingUrl(config: AppConfig, room: string, token?: string): string {
  const url = `${config.meetUrl}/${encodeURIComponent(room)}`;

  return token ? `${url}?jwt=${encodeURIComponent(token)}` : url;
}
