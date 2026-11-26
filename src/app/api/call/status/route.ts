import { cancelCall, visitorStatus } from "@/lib/callWidget";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";

/** Окно посетителя опрашивает статус звонка: ждёт / принят (адрес встречи) / пропущен. */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const status = await visitorStatus(await getDb(), getConfig(), token);

  return status
    ? Response.json(status, { headers: { "Cache-Control": "no-store" } })
    : Response.json({ error: "not found" }, { status: 404 });
}

/** Посетитель передумал. */
export async function DELETE(request: Request) {
  await cancelCall(await getDb(), new URL(request.url).searchParams.get("t") ?? "");

  return Response.json({ ok: true });
}
