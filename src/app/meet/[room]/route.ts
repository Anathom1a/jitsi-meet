import { redirect } from "next/navigation";

import { getAccount } from "@/lib/billing";
import { companyBackgroundUrl, recordBrandedRoom, recordOrganizerRoom } from "@/lib/branding";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { createMeetToken, meetingUrl, sanitizeRoomName } from "@/lib/meet";
import { getMeetingSettings } from "@/lib/meetingSummary";
import { getRoomAccess } from "@/lib/personalRooms";
import { getCurrentUser } from "@/lib/session";
import { isWebinarRoom } from "@/lib/webinars";

function redirectTo(location: string) {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

/**
 * Вход на встречу: выпускает JWT организатора по текущему тарифу и перенаправляет в Jitsi.
 * Сюда же ведёт TOKEN_AUTH_URL из docker-jitsi-meet.
 *
 * Чужая постоянная комната открывается гостем — без токена, иначе любой пользователь
 * кабинета стал бы модератором в комнате другого человека.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ room: string }> }) {
  const { room: rawRoom } = await ctx.params;
  const room = sanitizeRoomName(decodeURIComponent(rawRoom));

  if (!room) {
    redirect("/account?error=room");
  }
  // Вебинар: роли и ссылку зрителя выдаёт страница вебинара, а не обычный вход организатора.
  if (isWebinarRoom(room)) {
    redirect(`/webinar/${room}`);
  }
  const user = await getCurrentUser();

  if (!user) {
    redirect(`/login?room=${room}`);
  }
  const config = getConfig();
  const db = await getDb();
  const access = await getRoomAccess(db, room, user.id);

  if (access.role === "guest") {
    return redirectTo(meetingUrl(config, room));
  }
  const { plan } = await getAccount(db, config, user.id);

  if (access.role === "free") {
    // Брендинг компании организатора увидят и гости, пришедшие по ссылке.
    await recordBrandedRoom(db, config, room, user.id);
    // Запись этой встречи попадёт в кабинет организатора.
    await recordOrganizerRoom(db, room, user.id);
  }
  const token = await createMeetToken(config, {
    user,
    plan,
    room,
    personalRoom: access.role === "owner" ? { lobby: access.room.lobby, password: access.room.password } : undefined,
    companyBackground: await companyBackgroundUrl(db, config, user.id),
    chatHistory: (await getMeetingSettings(db, user.id)).saveChat,
  });

  return redirectTo(meetingUrl(config, room, token));
}
