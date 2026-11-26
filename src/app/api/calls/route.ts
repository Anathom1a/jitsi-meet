import { listCalls } from "@/lib/callWidget";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

/** Очередь звонков для страницы операторов (опрос раз в несколько секунд). */
export async function GET() {
  const user = await getCurrentUser();

  if (!user) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const { waiting } = await listCalls(await getDb(), user.id);

  return Response.json(
    { waiting: waiting.map(c => ({ id: c.publicId, name: c.name, contact: c.contact, pageUrl: c.pageUrl, createdAt: c.createdAt })) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
