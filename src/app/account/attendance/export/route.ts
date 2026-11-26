import { periodRange } from "../../stats/period";

import { attendanceCsv, attendanceJournal } from "@/lib/attendance";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

/** Журнал посещаемости в CSV для Excel. */
export async function GET(request: Request) {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const url = new URL(request.url);
  const period = periodRange(url.searchParams.get("period"));
  const room = url.searchParams.get("room")?.slice(0, 200) || null;
  const journal = await attendanceJournal(await getDb(), user.id, { room, from: period.from, to: period.to });

  return new Response(attendanceCsv(journal), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="chusoft-meet-attendance-${period.label}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
