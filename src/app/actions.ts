"use server";

import { redirect } from "next/navigation";
import * as z from "zod";

import { BillingError, setAutoRenew, startCheckout } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getGateway } from "@/lib/gateway";
import { generateRoomName, sanitizeRoomName } from "@/lib/meet";
import { endSession, getCurrentUser, startSession } from "@/lib/session";
import { createUser, verifyCredentials } from "@/lib/users";
import { MockGateway } from "@/lib/yookassa";

export interface FormState {
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

const RegisterSchema = z.object({
  name: z.string().trim().min(2, { error: "Укажите имя — от 2 символов" }).max(80),
  email: z.email({ error: "Проверьте email" }).trim(),
  password: z
    .string()
    .min(8, { error: "Пароль — от 8 символов" })
    .max(200)
    .regex(/[A-Za-zА-Яа-яЁё]/, { error: "Добавьте в пароль букву" })
    .regex(/[0-9]/, { error: "Добавьте в пароль цифру" }),
  consent: z.literal("on", { error: "Нужно согласие на обработку персональных данных" }),
});

const LoginSchema = z.object({
  email: z.email({ error: "Проверьте email" }).trim(),
  password: z.string().min(1, { error: "Введите пароль" }),
});

/** После входа: на встречу из Jitsi (?room=) или в кабинет. Другие адреса не принимаем. */
function afterLogin(roomInput: FormDataEntryValue | null): never {
  const room = typeof roomInput === "string" ? sanitizeRoomName(roomInput) : null;

  redirect(room ? `/meet/${room}` : "/account");
}

export async function register(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const parsed = RegisterSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const user = await createUser(await getDb(), parsed.data);

  if (!user) {
    return { fieldErrors: { email: ["Этот email уже зарегистрирован — войдите"] } };
  }
  await startSession(user.id);
  afterLogin(formData.get("room"));
}

export async function login(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const parsed = LoginSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const user = await verifyCredentials(await getDb(), parsed.data.email, parsed.data.password);

  if (!user) {
    return { error: "Неверный email или пароль" };
  }
  await startSession(user.id);
  afterLogin(formData.get("room"));
}

export async function logout(): Promise<void> {
  await endSession();
  redirect("/");
}

async function requireUser() {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }

  return user;
}

export async function createMeeting(formData: FormData): Promise<void> {
  await requireUser();
  const input = String(formData.get("room") ?? "").trim();
  const room = input ? sanitizeRoomName(input) : generateRoomName();

  redirect(room ? `/meet/${room}` : "/account?error=room");
}

export async function checkout(formData: FormData): Promise<void> {
  const user = await requireUser();

  if (formData.get("consent") !== "on") {
    redirect("/account?error=consent");
  }
  let url: string;

  try {
    const result = await startCheckout(await getDb(), getGateway(), getConfig(), {
      user,
      planId: String(formData.get("plan") ?? ""),
    });

    url = result.confirmationUrl;
  } catch (error) {
    console.error("checkout failed", error);
    redirect(`/account?error=${error instanceof BillingError ? "plan" : "payment"}`);
  }
  redirect(url);
}

export async function toggleAutoRenew(formData: FormData): Promise<void> {
  const user = await requireUser();

  await setAutoRenew(await getDb(), user.id, formData.get("enabled") === "true");
  redirect("/account");
}

/** Только для заглушки оплаты в разработке. */
export async function completeMockPayment(formData: FormData): Promise<void> {
  const gateway = getGateway();

  if (!(gateway instanceof MockGateway)) {
    redirect("/account");
  }
  const id = String(formData.get("id") ?? "");
  const payment = gateway.complete(id, formData.get("result") === "success");
  const rowId = payment.metadata?.payment_row_id ?? "";

  redirect(`/account/return?payment=${encodeURIComponent(rowId)}`);
}
