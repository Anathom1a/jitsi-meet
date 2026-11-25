import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getScheduledMeeting, meetingIcs } from "@/lib/schedule";
import { getCurrentUser } from "@/lib/session";

/** Файл .ics одной встречи организатора. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const { id } = await ctx.params;
  const meeting = await getScheduledMeeting(await getDb(), user.id, id);

  if (!meeting) {
    return new Response("not found", { status: 404 });
  }

  return new Response(meetingIcs(getConfig(), meeting, user), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="vstrecha-${meeting.id}.ics"`,
      "Cache-Control": "no-store",
    },
  });
}
