import { timingSafeEqual } from "node:crypto";

import * as z from "zod";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { tryGetMailer } from "@/lib/mailer";
import { RecordingUploadSchema, recordingsEnabled, registerRecording } from "@/lib/recordings";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return secret.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Готовая запись встречи от сервера записи (chusoft/recorder/finalize.sh в chusoft-meet).
 * Доступ — по общему секрету RECORDINGS_SECRET; адрес стоит закрыть в nginx для всех, кроме сервера Jibri.
 * Пока запись не включена на сервисе (MEET_SERVER_FEATURES), отвечает 503.
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!authorized(request.headers.get("authorization"), config.recordingsSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!recordingsEnabled(config)) {
    return Response.json({ error: "feature_disabled" }, { status: 503 });
  }
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = RecordingUploadSchema.safeParse(body);

  if (!parsed.success) {
    return Response.json({ error: "invalid_recording", details: z.flattenError(parsed.error).fieldErrors }, { status: 400 });
  }
  const result = await registerRecording(await getDb(), config, tryGetMailer(), parsed.data);

  return Response.json({ ok: true, id: result.id, owner_found: result.owner !== null }, { status: result.created ? 201 : 200 });
}
