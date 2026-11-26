"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import * as z from "zod";

import { deleteAccount } from "@/lib/accountDeletion";
import { auditOrgOf, logAudit } from "@/lib/audit";
import { API_KEY_MAX_ACTIVE, createApiKey, revokeApiKey } from "@/lib/apiKeys";
import { BillingError, getAccount, setAutoRenew, startCheckout } from "@/lib/billing";
import {
  bookSlot,
  cancelBookingByClient,
  cancelBookingBySpecialist,
  getBookingPageBySlug,
  saveBookingPage,
  WEEKDAYS,
  type WeeklyHours,
} from "@/lib/booking";
import {
  BACKGROUND_MAX_BYTES,
  type BrandingError,
  IMAGE_KINDS,
  type ImageKind,
  isImageKind,
  LOGO_MAX_BYTES,
  removeBrandingImage,
  resetBranding,
  saveBrandingImage,
  saveBrandingSettings,
} from "@/lib/branding";
import { acceptCall, getCallWidgetByPublicId, saveCallWidget, startCall } from "@/lib/callWidget";
import { getConfig } from "@/lib/config";
import {
  connectAmoCrm,
  connectBitrix24,
  CRM_NAMES,
  type CrmError,
  createCrmMeeting,
  disconnectCrm,
  getCrmConnection,
  parseCrmEntity,
} from "@/lib/crm";
import { getDb } from "@/lib/db";
import { deleteRecording } from "@/lib/recordings";
import {
  addTeamDomain,
  type DomainError,
  joinTeamByDomain,
  removeTeamDomain,
  setDomainAutoJoin,
  verifyTeamDomain,
} from "@/lib/teamDomains";
import { getGateway } from "@/lib/gateway";
import { EMBED_PLANS } from "@/lib/embed";
import { requestEmailChange } from "@/lib/emailChange";
import { sendVerificationEmail } from "@/lib/emailVerification";
import { checkLoginAllowed, formatRetryAfter, recordLoginAttempt } from "@/lib/loginThrottle";
import { approveKnock } from "@/lib/lobby";
import { getMailer, tryGetMailer } from "@/lib/mailer";
import { saveMeetingSettings } from "@/lib/meetingSummary";
import { createMessengerLinkToken, messengerStartUrl, unlinkMessenger } from "@/lib/messengers/bot";
import { getMessengerClient, messengerBotName, messengerConfigured } from "@/lib/messengers/registry";
import { shopGatewayFactory } from "@/lib/ticketGateway";
import {
  registerForWebinar,
  removeTicketShop,
  resendTicketLink,
  saveTicketShop,
  setRegistrationOpen,
} from "@/lib/tickets";
import { changePassword } from "@/lib/passwordChange";
import { generateRoomName, sanitizeRoomName } from "@/lib/meet";
import { requestPasswordReset, resetPassword } from "@/lib/passwordReset";
import { getRoomByUser, releaseRoom, saveRoom } from "@/lib/personalRooms";
import { cancelScheduledMeeting, rotateFeedToken, scheduleMeeting } from "@/lib/schedule";
import {
  acceptInvite,
  createTeam,
  deleteTeam,
  inviteMember,
  leaveTeam,
  removeMember,
  renameTeam,
  revokeInvite,
  TEAM_SEATS,
  type TeamError,
} from "@/lib/teams";
import { endSession, getCurrentUser, startSession } from "@/lib/session";
import { handleUpdate } from "@/lib/telegram/bot";
import { getTelegram } from "@/lib/telegram/client";
import { createLinkToken, unlinkTelegram } from "@/lib/telegram/linking";
import { createUser, verifyCredentials, verifyPassword } from "@/lib/users";
import {
  addSpeaker,
  createWebinar,
  deleteWebinar,
  getWebinarByRoom,
  MAX_SPEAKERS,
  MAX_WEBINARS,
  removeSpeaker,
  type WebinarError,
} from "@/lib/webinars";
import { EmailSchema, PasswordSchema } from "@/lib/validation";
import type { MockGateway } from "@/lib/yookassa";

export interface FormState {
  error?: string;
  /** Сообщение об успехе (форма запроса восстановления). */
  done?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

const RegisterSchema = z.object({
  name: z.string().trim().min(2, { error: "Укажите имя — от 2 символов" }).max(80),
  email: EmailSchema,
  password: PasswordSchema,
  consent: z.literal("on", { error: "Нужно согласие на обработку персональных данных" }),
});

const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, { error: "Введите пароль" }),
});

const ForgotSchema = z.object({ email: EmailSchema });

const ResetSchema = z
  .object({
    token: z.string().min(10).max(200),
    password: PasswordSchema,
    confirm: z.string(),
  })
  .refine((data) => data.password === data.confirm, { error: "Пароли не совпадают", path: ["confirm"] });

/** IP клиента из X-Real-IP, только если включён TRUST_PROXY (заголовок выставляет nginx). */
async function clientIp(): Promise<string | null> {
  if (!getConfig().trustProxy) {
    return null;
  }
  const ip = (await headers()).get("x-real-ip")?.trim();

  return ip && ip.length <= 45 && /^[0-9a-fA-F.:]+$/.test(ip) ? ip : null;
}

/** После входа: на встречу из Jitsi (?room=), к приглашению в команду (?team=) или в кабинет. */
function afterLogin(roomInput: FormDataEntryValue | null, teamInput: FormDataEntryValue | null = null): never {
  const room = typeof roomInput === "string" ? sanitizeRoomName(roomInput) : null;
  const team = typeof teamInput === "string" && /^[A-Za-z0-9_-]{32}$/.test(teamInput) ? teamInput : null;

  redirect(room ? `/meet/${room}` : team ? `/team/join?token=${team}` : "/account");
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
  try {
    await sendVerificationEmail(await getDb(), getMailer(), getConfig(), user);
  } catch (error) {
    // Регистрацию не срываем: письмо можно отправить повторно из кабинета.
    console.error("verification email failed", error);
  }
  await startSession(user.id);
  afterLogin(formData.get("room"), formData.get("team"));
}

export async function login(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const parsed = LoginSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const db = await getDb();
  const key = { email: parsed.data.email, ip: await clientIp() };
  const check = await checkLoginAllowed(db, key);

  if (!check.allowed) {
    return {
      error: `Слишком много неудачных попыток входа. Попробуйте через ${formatRetryAfter(check.retryAfterSec)} или восстановите пароль.`,
    };
  }
  const user = await verifyCredentials(db, parsed.data.email, parsed.data.password);

  await recordLoginAttempt(db, { ...key, success: user !== null });
  if (!user) {
    return { error: "Неверный email или пароль" };
  }
  // Сотрудник с почтой на подтверждённом домене компании сам попадает в её команду.
  await joinTeamByDomain(db, getConfig(), user);
  await startSession(user.id);
  afterLogin(formData.get("room"), formData.get("team"));
}

export async function forgotPassword(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const parsed = ForgotSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  try {
    await requestPasswordReset(await getDb(), getMailer(), getConfig(), parsed.data.email);
  } catch (error) {
    console.error("password reset email failed", error);

    return { error: "Не удалось отправить письмо. Попробуйте ещё раз чуть позже." };
  }

  // Одинаковый ответ для любого адреса: не раскрываем, кто зарегистрирован.
  return { done: "Если этот email зарегистрирован, мы отправили на него ссылку для смены пароля. Проверьте почту и папку «Спам»." };
}

export async function applyPasswordReset(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const parsed = ResetSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const userId = await resetPassword(await getDb(), parsed.data.token, parsed.data.password);

  if (!userId) {
    return { error: "Ссылка устарела или уже использована. Запросите новую." };
  }
  await startSession(userId);
  redirect("/account?notice=password");
}

const ChangeEmailSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, { error: "Введите текущий пароль" }),
});

const CHANGE_EMAIL_ERRORS: Record<string, string> = {
  same: "Это ваш текущий email.",
  taken: "Этот email уже используется другим аккаунтом.",
  "rate-limited": "Слишком много запросов на смену email. Попробуйте через час.",
};

export async function changeEmail(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = ChangeEmailSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const db = await getDb();
  // Неверный пароль здесь учитывается в том же лимите, что и при входе.
  const key = { email: user.email, ip: await clientIp() };
  const check = await checkLoginAllowed(db, key);

  if (!check.allowed) {
    return { error: `Слишком много неудачных попыток. Попробуйте через ${formatRetryAfter(check.retryAfterSec)}.` };
  }
  const passwordOk = await verifyPassword(db, user.id, parsed.data.password);

  await recordLoginAttempt(db, { ...key, success: passwordOk });
  if (!passwordOk) {
    return { fieldErrors: { password: ["Неверный пароль"] } };
  }
  let result: Awaited<ReturnType<typeof requestEmailChange>>;

  try {
    result = await requestEmailChange(db, getMailer(), getConfig(), user, parsed.data.email);
  } catch (error) {
    console.error("email change request failed", error);

    return { error: "Не удалось отправить письмо. Попробуйте ещё раз чуть позже." };
  }
  if (result !== "sent") {
    return result === "taken" ? { fieldErrors: { email: [CHANGE_EMAIL_ERRORS.taken] } } : { error: CHANGE_EMAIL_ERRORS[result] };
  }

  return {
    done: `Мы отправили ссылку на ${parsed.data.email.trim().toLowerCase()}. Email сменится, когда вы откроете её. Ссылка действует 24 часа.`,
  };
}

const ChangePasswordSchema = z
  .object({
    current: z.string().min(1, { error: "Введите текущий пароль" }),
    password: PasswordSchema,
    confirm: z.string(),
  })
  .refine((data) => data.password === data.confirm, { error: "Пароли не совпадают", path: ["confirm"] });

export async function changePasswordAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = ChangePasswordSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const db = await getDb();
  // Неверный текущий пароль учитывается в том же лимите, что и при входе.
  const key = { email: user.email, ip: await clientIp() };
  const check = await checkLoginAllowed(db, key);

  if (!check.allowed) {
    return { error: `Слишком много неудачных попыток. Попробуйте через ${formatRetryAfter(check.retryAfterSec)}.` };
  }
  const result = await changePassword(db, tryGetMailer(), getConfig(), user, {
    current: parsed.data.current,
    next: parsed.data.password,
  });

  await recordLoginAttempt(db, { ...key, success: result !== "wrong-password" });
  if (result === "wrong-password") {
    return { fieldErrors: { current: ["Неверный пароль"] } };
  }
  if (result === "same") {
    return { fieldErrors: { password: ["Новый пароль совпадает с текущим"] } };
  }
  // Все сессии завершены — заводим новую для этого устройства.
  await startSession(user.id);

  return { done: "Пароль изменён. На других устройствах нужно войти заново." };
}

const DeleteAccountSchema = z.object({
  password: z.string().min(1, { error: "Введите пароль" }),
  confirm: z.literal("on", { error: "Подтвердите, что понимаете последствия" }),
});

export async function deleteAccountAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = DeleteAccountSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  const db = await getDb();
  const key = { email: user.email, ip: await clientIp() };
  const check = await checkLoginAllowed(db, key);

  if (!check.allowed) {
    return { error: `Слишком много неудачных попыток. Попробуйте через ${formatRetryAfter(check.retryAfterSec)}.` };
  }
  const result = await deleteAccount(db, tryGetMailer(), getConfig(), user, parsed.data.password);

  if (result === "wrong-password") {
    await recordLoginAttempt(db, { ...key, success: false });

    return { fieldErrors: { password: ["Неверный пароль"] } };
  }
  await endSession();
  redirect("/account-deleted");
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

/** Запись в журнал действий администратора от имени текущего пользователя. */
async function audit(
  userId: string,
  action: Parameters<typeof logAudit>[1]["action"],
  details: string | null = null,
  orgId?: string,
): Promise<void> {
  await logAudit(await getDb(), { orgId, actorId: userId, action, details, ip: await clientIp() });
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
    const code =
      error instanceof BillingError ? (error.code === "email-not-verified" ? "verify" : error.code) : "payment";

    redirect(`/account?error=${code === "provider" ? "payment" : code}`);
  }
  redirect(url);
}

export async function resendVerification(): Promise<void> {
  const user = await requireUser();
  let result: Awaited<ReturnType<typeof sendVerificationEmail>>;

  try {
    result = await sendVerificationEmail(await getDb(), getMailer(), getConfig(), user);
  } catch (error) {
    console.error("verification email failed", error);
    redirect("/account?error=mail");
  }
  redirect(result === "rate-limited" ? "/account?error=verify-limit" : "/account?notice=verify-sent");
}

export async function toggleAutoRenew(formData: FormData): Promise<void> {
  const user = await requireUser();

  const enabled = formData.get("enabled") === "true";

  await setAutoRenew(await getDb(), user.id, enabled);
  await audit(user.id, "subscription.auto_renew", enabled ? "включено" : "выключено");
  redirect("/account");
}

const ROOM_ERRORS: Record<string, string> = {
  length: "Название — от 4 до 32 символов.",
  format: "Только латиница, цифры и дефис; начинается с буквы, без двойных дефисов.",
  reserved: "Это название занято системой, выберите другое.",
  taken: "Это название уже занято другим пользователем.",
};

export async function savePersonalRoom(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const { planId } = await getAccount(db, getConfig(), user.id);
  const existing = await getRoomByUser(db, user.id);

  // Новую комнату закрепляют на платном тарифе; уже закреплённую можно настраивать и после.
  if (!existing && planId === "free") {
    return { error: "Постоянная комната доступна на тарифах «Про» и «Бизнес»." };
  }
  const result = await saveRoom(db, user.id, {
    name: String(formData.get("name") ?? ""),
    lobby: formData.get("lobby") === "on",
    password: String(formData.get("password") ?? ""),
  });

  if ("error" in result) {
    return { fieldErrors: { name: [ROOM_ERRORS[result.error]] } };
  }

  return { done: `Сохранено: ${getConfig().meetUrl}/${result.room.name}` };
}

export async function releasePersonalRoom(): Promise<void> {
  const user = await requireUser();

  await releaseRoom(await getDb(), user.id);
  redirect("/account?notice=room-released");
}

export interface ApiKeyFormState extends FormState {
  /** Новый ключ — показывается один раз. */
  key?: string;
}

export async function createApiKeyAction(
  _prev: ApiKeyFormState | undefined,
  formData: FormData,
): Promise<ApiKeyFormState> {
  const user = await requireUser();
  const db = await getDb();
  const { planId } = await getAccount(db, getConfig(), user.id);

  if (!EMBED_PLANS.includes(planId)) {
    return { error: "Встраивание доступно на тарифе «Бизнес»." };
  }
  const result = await createApiKey(db, user.id, String(formData.get("name") ?? ""));

  if ("error" in result) {
    return result.error === "limit"
      ? { error: `Не больше ${API_KEY_MAX_ACTIVE} активных ключей. Отзовите ненужный.` }
      : { fieldErrors: { name: ["Укажите название ключа, например «Сайт школы»"] } };
  }

  await audit(user.id, "api_key.created", String(formData.get("name") ?? "").trim().slice(0, 60));

  return { key: result.key };
}

export async function revokeApiKeyAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  const id = String(formData.get("id") ?? "");

  if (await revokeApiKey(await getDb(), user.id, id)) {
    await audit(user.id, "api_key.revoked", `ключ №${id}`);
  }
  redirect("/account/developers?notice=revoked");
}

export async function connectTelegram(): Promise<void> {
  const user = await requireUser();
  const token = await createLinkToken(await getDb(), user.id);
  const { telegramBotUsername } = getConfig();

  // Без настоящего бота (разработка) — тот же /start в симуляторе.
  redirect(
    telegramBotUsername
      ? `https://t.me/${telegramBotUsername}?start=${token}`
      : `/dev/telegram?start=${encodeURIComponent(token)}`,
  );
}

export async function disconnectTelegram(): Promise<void> {
  const user = await requireUser();

  await unlinkTelegram(await getDb(), user.id);
  redirect("/account?notice=telegram-unlinked");
}

/** Симулятор бота в разработке: отправляет текст от имени тестового чата. */
export async function simulateTelegram(formData: FormData): Promise<void> {
  const telegram = getTelegram();

  if (telegram.kind !== "mock") {
    redirect("/account");
  }
  const chatId = Number(formData.get("chatId") ?? 0) || 1000001;

  await handleUpdate(await getDb(), telegram, getConfig(), {
    update_id: Date.now(),
    message: {
      message_id: Date.now(),
      chat: { id: chatId, type: "private" },
      from: { id: chatId, username: "dev_tester", first_name: "Dev" },
      text: String(formData.get("text") ?? ""),
    },
  });
  redirect(`/dev/telegram?chat=${chatId}`);
}

export async function scheduleMeetingAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await scheduleMeeting(await getDb(), getConfig(), tryGetMailer(), user, {
    title: String(formData.get("title") ?? ""),
    startsAt: String(formData.get("startsAt") ?? ""),
    durationMin: String(formData.get("durationMin") ?? "60"),
    usePersonalRoom: formData.get("usePersonalRoom") === "on",
    guests: String(formData.get("guests") ?? ""),
  });

  if (!result.ok) {
    return result.field ? { fieldErrors: { [result.field]: [result.error] } } : { error: result.error };
  }

  return {
    done: result.invited
      ? `Встреча запланирована, приглашения отправлены: ${result.invited}.`
      : "Встреча запланирована.",
  };
}

export async function cancelScheduledAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  await cancelScheduledMeeting(await getDb(), getConfig(), tryGetMailer(), user, String(formData.get("id") ?? ""));
  redirect("/account/calendar?notice=canceled");
}

export interface FeedFormState {
  url?: string;
}

export async function rotateFeedAction(): Promise<FeedFormState> {
  const user = await requireUser();
  const token = await rotateFeedToken(await getDb(), user.id);

  return { url: `${getConfig().appUrl}/api/calendar/${token}.ics` };
}

const TEAM_ERRORS: Record<TeamError, string> = {
  plan_required: "Команду можно создать на собственном тарифе «Бизнес».",
  already_in_team: "Вы уже состоите в команде. Сначала выйдите из неё.",
  not_owner: "Управлять командой может только её владелец.",
  seats: `В команде не больше ${TEAM_SEATS} мест, включая ожидающие приглашения.`,
  already_member: "Этот человек уже в команде.",
  invalid_invite: "Приглашение устарело, отозвано или уже принято.",
  wrong_email: "Приглашение отправлено на другой email. Войдите в аккаунт с этим адресом.",
  name: "Укажите название команды.",
  email: "Проверьте email.",
};

export async function createTeamAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const result = await createTeam(await getDb(), getConfig(), user, name);

  if ("error" in result) {
    return { error: TEAM_ERRORS[result.error] };
  }
  await audit(user.id, "team.created", name);
  redirect("/account/team");
}

export async function inviteMemberAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const email = String(formData.get("email") ?? "");
  const result = await inviteMember(await getDb(), getConfig(), tryGetMailer(), user, email);

  if ("error" in result) {
    return { error: TEAM_ERRORS[result.error] };
  }
  await audit(user.id, "team.invite_sent", email.trim().toLowerCase());

  return { done: `Приглашение отправлено на ${email.trim().toLowerCase()}.` };
}

export async function renameTeamAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  const name = String(formData.get("name") ?? "").trim().slice(0, 80);

  if (await renameTeam(await getDb(), user, name)) {
    await audit(user.id, "team.renamed", name);
  }
  redirect("/account/team");
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  const db = await getDb();
  const id = String(formData.get("id") ?? "");
  const invite = await db.query<{ email: string }>("SELECT email FROM team_invites WHERE token_hash = $1", [id]);

  if (await revokeInvite(db, user, id)) {
    await audit(user.id, "team.invite_revoked", invite[0]?.email ?? null);
  }
  redirect("/account/team");
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  const db = await getDb();
  const id = String(formData.get("id") ?? "");
  const member = /^\d+$/.test(id) ? await db.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [id]) : [];

  if (await removeMember(db, user, id)) {
    await audit(user.id, "team.member_removed", member[0]?.email ?? null);
  }
  redirect("/account/team");
}

export async function leaveTeamAction(): Promise<void> {
  const user = await requireUser();

  const orgId = await auditOrgOf(await getDb(), user.id);

  if (await leaveTeam(await getDb(), user)) {
    await audit(user.id, "team.member_left", user.email, orgId);
  }
  redirect("/account?notice=team-left");
}

export async function deleteTeamAction(): Promise<void> {
  const user = await requireUser();

  if (await deleteTeam(await getDb(), user)) {
    await audit(user.id, "team.deleted", null, user.id);
  }
  redirect("/account?notice=team-deleted");
}

export async function acceptInviteAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const token = String(formData.get("token") ?? "");
  const result = await acceptInvite(await getDb(), user, token);

  if ("error" in result) {
    redirect(`/team/join?token=${encodeURIComponent(token)}&error=${result.error}`);
  }
  await audit(user.id, "team.member_joined", user.email);
  redirect("/account?notice=team-joined");
}

/** Только для заглушки оплаты в разработке. */
export async function completeMockPayment(formData: FormData): Promise<void> {
  const current = getGateway();

  // По kind, а не instanceof: в dev класс пересоздаётся при перезагрузке модулей.
  if (current.kind !== "mock") {
    redirect("/account");
  }
  const gateway = current as MockGateway;
  const id = String(formData.get("id") ?? "");
  const payment = gateway.complete(id, formData.get("result") === "success");
  const rowId = payment.metadata?.payment_row_id ?? "";

  if (payment.metadata?.kind === "ticket") {
    redirect(`/w/return/${encodeURIComponent(payment.metadata.ticket_id ?? "")}`);
  }

  redirect(`/account/return?payment=${encodeURIComponent(rowId)}`);
}

const WEBINAR_ERRORS: Record<WebinarError, string> = {
  plan_required: "Вебинары доступны на тарифе «Бизнес».",
  title: "Укажите название до 120 символов.",
  starts_at: "Проверьте дату и время начала.",
  speakers: `Проверьте email спикеров: не больше ${MAX_SPEAKERS} адресов через запятую.`,
  limit: `Не больше ${MAX_WEBINARS} вебинаров. Удалите прошедшие.`,
  not_found: "Вебинар не найден.",
  price: "Цена билета — от 1 до 100 000 ₽, число мест — целое число.",
};

export async function createWebinarAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await createWebinar(await getDb(), getConfig(), tryGetMailer(), user, {
    title: String(formData.get("title") ?? ""),
    startsAt: String(formData.get("startsAt") ?? ""),
    speakers: String(formData.get("speakers") ?? ""),
    paid: formData.get("paid") === "on",
    priceRub: String(formData.get("priceRub") ?? ""),
    ticketLimit: String(formData.get("ticketLimit") ?? ""),
  });

  if ("error" in result) {
    return { error: WEBINAR_ERRORS[result.error] };
  }
  await audit(user.id, "webinar.created", result.webinar.title);
  redirect(`/webinar/${result.webinar.room}`);
}

export async function addSpeakerAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const email = String(formData.get("email") ?? "");
  const result = await addSpeaker(await getDb(), getConfig(), tryGetMailer(), user, String(formData.get("room") ?? ""), email);

  if ("error" in result) {
    return { error: WEBINAR_ERRORS[result.error] };
  }

  revalidatePath(`/webinar/${String(formData.get("room") ?? "")}`);

  return { done: `Спикер добавлен, приглашение отправлено на ${email.trim().toLowerCase()}.` };
}

export async function removeSpeakerAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const room = String(formData.get("room") ?? "");

  await removeSpeaker(await getDb(), user, room, String(formData.get("email") ?? ""));
  redirect(`/webinar/${encodeURIComponent(room)}`);
}

export async function deleteWebinarAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  const room = String(formData.get("room") ?? "");

  if (await deleteWebinar(await getDb(), user, room)) {
    await audit(user.id, "webinar.deleted", room);
  }
  redirect("/account/webinars?notice=deleted");
}

const BRANDING_ERRORS: Record<BrandingError, string> = {
  plan_required: "Брендинг доступен владельцу тарифа «Бизнес».",
  color: "Цвет — в формате #RRGGBB.",
  url: "Ссылка должна начинаться с https://.",
  image_type: "Подойдёт PNG, JPEG или WebP (логотип — ещё и SVG).",
  image_size: `Логотип — до ${LOGO_MAX_BYTES / 1024} КБ, фоны — до ${BACKGROUND_MAX_BYTES / 1024 / 1024} МБ.`,
};

const IMAGE_LABELS: Record<ImageKind, string> = {
  logo: "Логотип",
  background: "Фон",
  virtual: "Виртуальный фон",
};

export async function saveBrandingAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const config = getConfig();
  const result = await saveBrandingSettings(db, config, user.id, {
    accentColor: String(formData.get("accentColor") ?? ""),
    backgroundColor: String(formData.get("backgroundColor") ?? ""),
    logoClickUrl: String(formData.get("logoClickUrl") ?? ""),
    virtualBackgroundDefault: formData.get("virtualBackgroundDefault") === "on",
  });

  if ("error" in result) {
    return { error: BRANDING_ERRORS[result.error] };
  }
  for (const kind of IMAGE_KINDS) {
    const file = formData.get(kind);

    if (file instanceof File && file.size > 0) {
      const saved = await saveBrandingImage(db, config, user.id, kind, new Uint8Array(await file.arrayBuffer()));

      if ("error" in saved) {
        return { error: `${IMAGE_LABELS[kind]}: ${BRANDING_ERRORS[saved.error]}` };
      }
    }
  }
  await audit(user.id, "branding.saved");
  revalidatePath("/account/branding");

  return { done: "Брендинг сохранён. Во встречах он появится в течение минуты." };
}

export async function removeBrandingImageAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const value = formData.get("kind");
  const kind: ImageKind = isImageKind(value) ? value : "logo";

  await removeBrandingImage(await getDb(), user.id, kind);
  await audit(user.id, "branding.image_removed", IMAGE_LABELS[kind]);
  redirect("/account/branding");
}

export async function resetBrandingAction(): Promise<void> {
  const user = await requireUser();

  await resetBranding(await getDb(), user.id);
  await audit(user.id, "branding.reset");
  redirect("/account/branding?notice=reset");
}

export async function deleteRecordingAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  let notice = "deleted";

  try {
    if (!(await deleteRecording(await getDb(), getConfig(), user.id, id))) {
      notice = "missing";
    }
  } catch (error) {
    console.error("recording delete failed", error);
    notice = "delete-failed";
  }
  redirect(`/account/recordings?notice=${notice}`);
}

const DOMAIN_ERRORS: Record<DomainError, string> = {
  not_owner: "Домены добавляет владелец команды.",
  plan_required: "Вход по корпоративной почте доступен на тарифе «Бизнес».",
  domain: "Укажите домен, например romashka.ru.",
  public_domain: "Публичные почтовые сервисы (mail.ru, yandex.ru, gmail.com и т. п.) добавить нельзя.",
  taken: "Этот домен уже подключён к другой команде.",
  limit: "Не больше 5 доменов.",
  not_found: "Домен не найден.",
};

export async function addTeamDomainAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await addTeamDomain(await getDb(), getConfig(), user, String(formData.get("domain") ?? ""), await clientIp());

  if ("error" in result) {
    return { error: DOMAIN_ERRORS[result.error] };
  }
  revalidatePath("/account/team");

  return { done: `Домен ${result.domain} добавлен. Добавьте запись TXT и нажмите «Проверить».` };
}

export async function verifyTeamDomainAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const result = await verifyTeamDomain(await getDb(), getConfig(), user, String(formData.get("domain") ?? ""), await clientIp());

  redirect(`/account/team?domain=${"error" in result ? "error" : result.verified ? "verified" : "pending"}`);
}

export async function setDomainAutoJoinAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  await setDomainAutoJoin(
    await getDb(),
    user,
    String(formData.get("domain") ?? ""),
    formData.get("autoJoin") === "true",
    await clientIp(),
  );
  redirect("/account/team");
}

export async function removeTeamDomainAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  await removeTeamDomain(await getDb(), user, String(formData.get("domain") ?? ""), await clientIp());
  redirect("/account/team");
}

export async function saveBookingPageAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const hours: WeeklyHours = WEEKDAYS.map((_, i) =>
    formData.get(`day${i}_on`) === "on"
      ? [[String(formData.get(`day${i}_from`) ?? ""), String(formData.get(`day${i}_to`) ?? "")] as [string, string]]
      : [],
  );
  const result = await saveBookingPage(await getDb(), getConfig(), user, {
    slug: String(formData.get("slug") ?? ""),
    title: String(formData.get("title") ?? ""),
    description: String(formData.get("description") ?? ""),
    durationMin: String(formData.get("durationMin") ?? ""),
    bufferMin: String(formData.get("bufferMin") ?? "0"),
    minNoticeMin: String(Number(formData.get("minNoticeHours") ?? 0) * 60),
    horizonDays: String(formData.get("horizonDays") ?? ""),
    enabled: formData.get("enabled") === "on",
    hours,
  });

  if (!result.ok) {
    return result.field ? { fieldErrors: { [result.field]: [result.error] } } : { error: result.error };
  }
  revalidatePath("/account/booking");

  return { done: `Сохранено. Ссылка для клиентов: ${getConfig().appUrl}/book/${result.page.slug}` };
}

export async function cancelBookingAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  await cancelBookingBySpecialist(await getDb(), getConfig(), tryGetMailer(), user, String(formData.get("id") ?? ""));
  redirect("/account/booking?notice=canceled");
}

export interface BookFormState extends FormState {
  /** Запись создана: время для экрана подтверждения. */
  bookedAt?: string;
}

/** Публичная запись клиента (без входа в кабинет). */
export async function bookSlotAction(_prev: BookFormState | undefined, formData: FormData): Promise<BookFormState> {
  // Ловушка для ботов: поле скрыто от людей.
  if (String(formData.get("website") ?? "")) {
    return { error: "Не удалось записаться." };
  }
  const db = await getDb();
  const page = await getBookingPageBySlug(db, String(formData.get("slug") ?? ""));

  if (!page) {
    return { error: "Страница записи не найдена." };
  }
  const result = await bookSlot(db, getConfig(), tryGetMailer(), page, {
    startsAt: String(formData.get("startsAt") ?? ""),
    name: String(formData.get("name") ?? ""),
    email: String(formData.get("email") ?? ""),
    comment: String(formData.get("comment") ?? ""),
  });

  if (!result.ok) {
    return result.field && result.field !== "startsAt" ? { fieldErrors: { [result.field]: [result.error] } } : { error: result.error };
  }

  return { bookedAt: result.booking.startsAt.toISOString(), done: result.booking.clientEmail };
}

export async function cancelBookingByClientAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");

  await cancelBookingByClient(await getDb(), getConfig(), tryGetMailer(), token);
  redirect(`/book/cancel/${encodeURIComponent(token)}?done=1`);
}

export async function saveTicketShopAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await saveTicketShop(
    await getDb(),
    getConfig(),
    user.id,
    {
      shopId: String(formData.get("shopId") ?? ""),
      secretKey: String(formData.get("secretKey") ?? ""),
      sendReceipt: formData.get("sendReceipt") === "on",
      vatCode: String(formData.get("vatCode") ?? "1"),
    },
    shopGatewayFactory(),
  );

  if (!result.ok) {
    return result.field ? { fieldErrors: { [result.field]: [result.error] } } : { error: result.error };
  }
  await audit(user.id, "tickets.shop_saved");
  revalidatePath("/account/webinars");

  return { done: "Магазин ЮKassa подключён. Деньги за билеты будут приходить в него." };
}

export async function removeTicketShopAction(): Promise<void> {
  const user = await requireUser();

  await removeTicketShop(await getDb(), user.id);
  await audit(user.id, "tickets.shop_removed");
  redirect("/account/webinars");
}

export async function setRegistrationOpenAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const room = String(formData.get("room") ?? "");

  await setRegistrationOpen(await getDb(), user.id, room, formData.get("open") === "true");
  redirect(`/webinar/${encodeURIComponent(room)}`);
}

export interface RegisterFormState extends FormState {
  registered?: boolean;
}

/** Публичная регистрация на вебинар (без входа в кабинет). Платный — переход на оплату ЮKassa. */
export async function registerWebinarAction(_prev: RegisterFormState | undefined, formData: FormData): Promise<RegisterFormState> {
  if (String(formData.get("website") ?? "")) {
    return { error: "Не удалось зарегистрироваться." };
  }
  const db = await getDb();
  const webinar = await getWebinarByRoom(db, String(formData.get("room") ?? ""));

  if (!webinar) {
    return { error: "Вебинар не найден." };
  }
  const input = { name: String(formData.get("name") ?? ""), email: String(formData.get("email") ?? "") };

  if (formData.get("resend") === "1") {
    await resendTicketLink(db, getConfig(), tryGetMailer(), webinar, input.email);

    return { done: "Если этот email зарегистрирован, мы отправили на него новую ссылку для входа." };
  }
  const result = await registerForWebinar(db, getConfig(), tryGetMailer(), webinar, input, shopGatewayFactory());

  if (!result.ok) {
    return result.field ? { fieldErrors: { [result.field]: [result.error] } } : { error: result.error };
  }
  if (result.kind === "payment") {
    redirect(result.confirmationUrl);
  }

  return { registered: true, done: result.ticket.email };
}

/** Привязка бота MAX или VK: одноразовая ссылка, открывающая бота с токеном. */
export async function connectMessengerAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const platform = formData.get("platform") === "vk" ? "vk" : "max";

  if (!messengerConfigured(platform)) {
    redirect("/account");
  }
  const token = await createMessengerLinkToken(await getDb(), platform, user.id);

  redirect(messengerStartUrl(platform, messengerBotName(platform), token));
}

export async function disconnectMessengerAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const platform = formData.get("platform") === "vk" ? "vk" : "max";

  await unlinkMessenger(await getDb(), platform, user.id);
  redirect("/account?notice=messenger-unlinked");
}

const CRM_ERRORS: Record<CrmError, string> = {
  plan_required: "Интеграции с CRM доступны на тарифах «Про» и «Бизнес».",
  encryption: "Интеграции пока не настроены на сервере.",
  url: "Проверьте адрес: вебхук Битрикс24 вида https://портал.bitrix24.ru/rest/1/код/ или поддомен amoCRM.",
  token: "CRM не приняла ключ. Проверьте вебхук или токен.",
  unreachable: "Не удалось связаться с CRM, попробуйте позже.",
  scope: "У вебхука нет прав «CRM». Добавьте их в настройках вебхука.",
};

export async function connectCrmAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const db = await getDb();
  const kind = formData.get("kind") === "amocrm" ? "amocrm" : "bitrix24";
  const result = kind === "bitrix24"
    ? await connectBitrix24(db, getConfig(), user.id, String(formData.get("webhook") ?? ""))
    : await connectAmoCrm(db, getConfig(), user.id, {
        account: String(formData.get("account") ?? ""),
        token: String(formData.get("token") ?? ""),
      });

  if (!result.ok) {
    return { error: CRM_ERRORS[result.error] };
  }
  await audit(user.id, "crm.connected", CRM_NAMES[kind]);
  revalidatePath("/account/integrations");

  return { done: `${CRM_NAMES[kind]} подключён.` };
}

export async function disconnectCrmAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const kind = formData.get("kind") === "amocrm" ? "amocrm" : "bitrix24";

  await disconnectCrm(await getDb(), user.id, kind);
  await audit(user.id, "crm.disconnected", CRM_NAMES[kind]);
  redirect("/account/integrations");
}

/** Встреча из карточки CRM (страница /crm/create). */
export async function createCrmMeetingAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const db = await getDb();
  const connection = await getCrmConnection(db, String(formData.get("c") ?? ""));

  if (!connection || connection.userId !== user.id) {
    redirect("/account/integrations");
  }
  const entity = parseCrmEntity(connection.kind, String(formData.get("type") ?? ""), String(formData.get("id") ?? ""));

  if (!entity) {
    redirect("/account/integrations");
  }
  const result = await createCrmMeeting(db, getConfig(), user.id, connection, entity);

  redirect(`/crm/create?done=${result.room}&commented=${result.commented ? 1 : 0}`);
}

export async function saveMeetingSettingsAction(formData: FormData): Promise<void> {
  const user = await requireUser();

  await saveMeetingSettings(await getDb(), user.id, {
    saveChat: formData.get("saveChat") === "on",
    meetingSummary: formData.get("meetingSummary") === "on",
  });
  redirect("/account/settings?notice=meetings#meetings");
}

export async function approveKnockAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const token = String(formData.get("token") ?? "");
  const result = await approveKnock(await getDb(), getConfig(), user.id, token);

  redirect(`/lobby/${encodeURIComponent(token)}?result=${result}`);
}

export interface CallWidgetFormState extends FormState {
  snippet?: string;
}

export async function saveCallWidgetAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await saveCallWidget(await getDb(), getConfig(), user.id, {
    title: String(formData.get("title") ?? ""),
    origins: String(formData.get("origins") ?? ""),
    enabled: formData.get("enabled") === "on",
  });

  if (!result.ok) {
    return { error: result.error };
  }
  await audit(user.id, "call_widget.saved", result.widget.allowedOrigins.join(", "));
  revalidatePath("/account/calls");

  return { done: "Сохранено." };
}

/** Посетитель сайта встаёт в очередь (окно /call/<id>, без входа). */
export async function startCallAction(_prev: FormState | undefined, formData: FormData): Promise<FormState> {
  if (String(formData.get("website") ?? "")) {
    return { error: "Не удалось позвонить." };
  }
  const db = await getDb();
  const widget = await getCallWidgetByPublicId(db, String(formData.get("w") ?? ""));

  if (!widget) {
    return { error: "Кнопка не найдена." };
  }
  let telegram = null;

  try {
    telegram = getTelegram();
  } catch {
    telegram = null;
  }
  const result = await startCall(db, getConfig(), { telegram, messengers: { max: getMessengerClient("max"), vk: getMessengerClient("vk") } }, widget, {
    name: String(formData.get("name") ?? ""),
    contact: String(formData.get("contact") ?? ""),
    pageUrl: String(formData.get("page") ?? ""),
    ip: await clientIp(),
  });

  if (!result.ok) {
    return { error: result.error };
  }
  redirect(`/call/r/${result.visitorToken}`);
}

export async function acceptCallAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const room = await acceptCall(await getDb(), getConfig(), user.id, String(formData.get("id") ?? ""));

  redirect(room ? `/meet/${room}` : "/account/calls?notice=taken");
}
