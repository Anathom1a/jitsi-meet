import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { attendanceCsv, attendanceReport } from "@/lib/tickets";
import { getWebinarByRoom } from "@/lib/webinars";

/** Отчёт о регистрациях и посещаемости вебинара в CSV (только ведущему). */
export async function GET(_request: Request, ctx: { params: Promise<{ room: string }> }) {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const db = await getDb();
  const webinar = await getWebinarByRoom(db, (await ctx.params).room);

  if (!webinar || webinar.ownerUserId !== user.id) {
    return new Response("Not found", { status: 404 });
  }

  return new Response(attendanceCsv(await attendanceReport(db, webinar)), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="webinar-${webinar.room}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
