import { timingSafeEqual } from "node:crypto";

import * as z from "zod";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getTelegram } from "@/lib/telegram/client";
import { tryGetMailer } from "@/lib/mailer";
import { handleKnock } from "@/lib/lobby";
import { KnockEventSchema, MeetingEventSchema, recordMeetingEvent } from "@/lib/meetingStats";
import { getMessengerClient } from "@/lib/messengers/registry";
import { afterMeetingEnded, storeMeetingChat } from "@/lib/meetingSummary";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * События встреч от Prosody (mod_chusoft_events): joined / left / ended.
 * Доступ — по общему секрету MEET_EVENTS_SECRET. Адрес стоит закрыть в nginx для всех,
 * кроме сервера Jitsi.
 */
export async function POST(request: Request) {
  if (!authorized(request.headers.get("authorization"), getConfig().meetEventsSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  const knock = KnockEventSchema.safeParse(body);

  if (knock.success) {
    let telegram = null;

    try {
      telegram = getTelegram();
    } catch {
      telegram = null;
    }
    try {
      await handleKnock(await getDb(), getConfig(), {
        telegram,
        messengers: { max: getMessengerClient("max"), vk: getMessengerClient("vk") },
      }, knock.data);
    } catch (error) {
      console.error("lobby knock failed", knock.data.room, error);
    }

    return Response.json({ ok: true }, { status: 202 });
  }
  const parsed = MeetingEventSchema.safeParse(body);

  if (!parsed.success) {
    return Response.json({ error: "invalid_event", details: z.flattenError(parsed.error).fieldErrors }, { status: 400 });
  }
  const db = await getDb();

  await recordMeetingEvent(db, parsed.data);
  if (parsed.data.type === "ended") {
    // Итоги и чат — после записи события; сбой письма или CRM не должен вызывать повтор события.
    try {
      await storeMeetingChat(db, parsed.data.meeting, parsed.data.chat ?? []);
      await afterMeetingEnded(db, getConfig(), tryGetMailer(), parsed.data.meeting);
    } catch (error) {
      console.error("meeting summary failed", parsed.data.meeting, error);
    }
  }

  return Response.json({ ok: true }, { status: 202 });
}
