import { randomBytes } from "node:crypto";

import * as z from "zod";

import { getAccount } from "./billing";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { createMeetToken, meetingUrl, sanitizeRoomName } from "./meet";
import { getRoomByName } from "./personalRooms";
import type { PlanId } from "./plans";

/** Тарифы, на которых доступно встраивание. */
export const EMBED_PLANS: PlanId[] = ["business"];

export const EmbedRequestSchema = z.object({
  /** Имя комнаты на стороне клиента; итоговое имя получает префикс аккаунта. Пусто — случайное. */
  room: z.string().max(48).optional(),
  /** Имя участника, как его увидят остальные. */
  name: z.string().trim().min(1).max(80),
  email: z.email().optional(),
  /** true — модератор (ведущий), false — обычный участник. */
  moderator: z.boolean().default(false),
  /** Срок жизни токена, минут (5–1440). */
  ttlMinutes: z.number().int().min(5).max(1440).default(120),
});

export type EmbedRequest = z.input<typeof EmbedRequestSchema>;

export interface EmbedMeeting {
  room: string;
  domain: string;
  url: string;
  jwt: string;
  expiresAt: string;
}

export type EmbedResult =
  | { ok: true; meeting: EmbedMeeting }
  | { ok: false; status: 403 | 409 | 422; error: string; details?: unknown };

/** Префикс комнат аккаунта: изолирует комнаты клиента от чужих и публичных. */
export function embedRoomPrefix(userId: string): string {
  return `c${userId}-`;
}

/**
 * Создаёт токен для встраивания: сервер клиента вызывает POST /api/v1/meetings,
 * а браузер открывает встречу через iframe API Jitsi с этим JWT.
 * Лимиты и функции — по тарифу владельца ключа.
 */
export async function createEmbedMeeting(
  db: Db,
  config: AppConfig,
  owner: { keyId: string; userId: string },
  body: unknown,
  now = new Date(),
): Promise<EmbedResult> {
  const parsed = EmbedRequestSchema.safeParse(body);

  if (!parsed.success) {
    return { ok: false, status: 422, error: "invalid_request", details: z.flattenError(parsed.error).fieldErrors };
  }
  const input = parsed.data;
  const { plan, planId } = await getAccount(db, config, owner.userId, now);

  if (!EMBED_PLANS.includes(planId)) {
    return { ok: false, status: 403, error: "plan_required" };
  }
  const slug = input.room ? sanitizeRoomName(input.room) : randomBytes(6).toString("hex");

  if (!slug) {
    return { ok: false, status: 422, error: "invalid_room" };
  }
  const room = sanitizeRoomName(`${embedRoomPrefix(owner.userId)}${slug}`);

  if (!room) {
    return { ok: false, status: 422, error: "invalid_room" };
  }
  if (await getRoomByName(db, room)) {
    return { ok: false, status: 409, error: "room_taken" };
  }
  const ttlSec = input.ttlMinutes * 60;
  const jwt = await createMeetToken(config, {
    user: {
      id: `embed-${owner.keyId}-${randomBytes(4).toString("hex")}`,
      name: input.name,
      email: input.email,
    },
    plan,
    room,
    moderator: input.moderator,
    ttlSec,
    now,
  });

  return {
    ok: true,
    meeting: {
      room,
      domain: config.meetDomain,
      url: meetingUrl(config, room, jwt),
      jwt,
      expiresAt: new Date(now.getTime() + ttlSec * 1000).toISOString(),
    },
  };
}
