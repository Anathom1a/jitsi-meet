import { redirect } from "next/navigation";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { getWebinarByRoom, joinWebinar } from "@/lib/webinars";

/**
 * Вход в вебинар из кабинета: ведущему и спикеру — JWT основной комнаты, остальным — ссылка зрителя.
 * 303 с no-store: ссылка с токеном не должна кешироваться.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ room: string }> }) {
  const { room } = await ctx.params;
  const db = await getDb();
  const webinar = await getWebinarByRoom(db, room);

  if (!webinar) {
    redirect("/account/webinars");
  }
  const user = await getCurrentUser();

  if (!user) {
    redirect(`/login?room=${webinar.room}`);
  }
  const result = await joinWebinar(db, getConfig(), webinar, user);

  if ("error" in result) {
    redirect(`/webinar/${webinar.room}?error=${result.error}`);
  }

  return new Response(null, { status: 303, headers: { Location: result.url, "Cache-Control": "no-store" } });
}
