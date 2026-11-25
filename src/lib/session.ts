import { cookies } from "next/headers";

import { getConfig } from "./config";
import { getDb } from "./db";
import { createSession, deleteSession, getUserBySession, type User } from "./users";

const COOKIE = "chusoft_sid";

export async function startSession(userId: string): Promise<void> {
  const { token, expiresAt } = await createSession(await getDb(), userId);
  const cookieStore = await cookies();

  cookieStore.set(COOKIE, token, {
    httpOnly: true,
    secure: getConfig().isProduction,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function getCurrentUser(): Promise<User | null> {
  const token = (await cookies()).get(COOKIE)?.value;

  if (!token) {
    return null;
  }

  return getUserBySession(await getDb(), token);
}

export async function endSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE)?.value;

  if (token) {
    await deleteSession(await getDb(), token);
  }
  cookieStore.delete(COOKIE);
}
