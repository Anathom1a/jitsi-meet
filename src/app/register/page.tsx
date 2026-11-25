import { redirect } from "next/navigation";

import { AuthForm } from "../ui/AuthForm";

import { getConfig } from "@/lib/config";
import { sanitizeRoomName } from "@/lib/meet";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Регистрация — Чусофт встреча" };

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const room = typeof params.room === "string" ? (sanitizeRoomName(params.room) ?? undefined) : undefined;

  if (await getCurrentUser()) {
    redirect(room ? `/meet/${room}` : "/account");
  }

  return <AuthForm mode="register" room={room} consentUrl={getConfig().consentUrl} privacyUrl={getConfig().privacyUrl} />;
}
