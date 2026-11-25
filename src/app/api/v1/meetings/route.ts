import { consumeApiRequest, verifyApiKey } from "@/lib/apiKeys";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { createEmbedMeeting } from "@/lib/embed";

const JSON_HEADERS = { "Cache-Control": "no-store" };

function error(status: number, code: string, details?: unknown) {
  return Response.json({ error: code, ...(details ? { details } : {}) }, { status, headers: JSON_HEADERS });
}

/**
 * API встраивания: сервер клиента создаёт встречу и получает JWT для iframe API Jitsi.
 *
 *   POST /api/v1/meetings
 *   Authorization: Bearer chm_xxxxxxxx_...
 *   { "room": "lesson-42", "name": "Анна", "moderator": true, "ttlMinutes": 120 }
 *
 * Ключ — секрет сервера клиента: CORS не разрешён, из браузера вызывать нельзя.
 */
export async function POST(request: Request) {
  const header = request.headers.get("authorization") ?? "";

  if (!header.startsWith("Bearer ")) {
    return error(401, "unauthorized");
  }
  const db = await getDb();
  const owner = await verifyApiKey(db, header.slice("Bearer ".length));

  if (!owner) {
    return error(401, "unauthorized");
  }
  if (!(await consumeApiRequest(db, owner.keyId))) {
    return error(429, "rate_limited");
  }
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return error(422, "invalid_json");
  }
  const result = await createEmbedMeeting(db, getConfig(), owner, body);

  if (!result.ok) {
    return error(result.status, result.error, result.details);
  }

  return Response.json(result.meeting, { status: 201, headers: JSON_HEADERS });
}
