import { redirect } from "next/navigation";

import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { createMeetToken, meetingUrl, sanitizeRoomName } from "@/lib/meet";
import { getCurrentUser } from "@/lib/session";

/**
 * Вход организатора на встречу: выпускает JWT по текущему тарифу
 * и перенаправляет в Jitsi. Сюда же ведёт TOKEN_AUTH_URL из docker-jitsi-meet.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ room: string }> }) {
  const { room: rawRoom } = await ctx.params;
  const room = sanitizeRoomName(decodeURIComponent(rawRoom));

  if (!room) {
    redirect("/account?error=room");
  }
  const user = await getCurrentUser();

  if (!user) {
    redirect(`/login?room=${room}`);
  }
  const config = getConfig();
  const { plan } = await getAccount(await getDb(), config, user.id);
  const token = await createMeetToken(config, { user, plan, room });

  return new Response(null, {
    status: 303,
    headers: { Location: meetingUrl(config, room, token), "Cache-Control": "no-store" },
  });
}
