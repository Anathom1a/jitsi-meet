import { getDb } from "@/lib/db";
import { getStatsReport, statsToCsv } from "@/lib/meetingStats";
import { getCurrentUser } from "@/lib/session";

import { periodRange } from "../period";

/** Выгрузка статистики в CSV для Excel. */
export async function GET(request: Request) {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const url = new URL(request.url);
  const { from, to, label } = periodRange(url.searchParams.get("period"));
  const report = await getStatsReport(await getDb(), user.id, from, to);

  return new Response(statsToCsv(report), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="chusoft-meet-stats-${label}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
