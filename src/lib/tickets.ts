import { randomBytes } from "node:crypto";

import * as z from "zod";

import { getAccount } from "./billing";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { createMeetToken, meetingUrl } from "./meet";
import { formatMoscow } from "./schedule";
import { encryptionAvailable, open, seal } from "./secretBox";
import { hashToken, normalizeEmail } from "./users";
import { isPaidWebinarRoom, viewerUrl, type Webinar } from "./webinars";
import { type PaymentGateway, rubToAmount, YooKassaGateway } from "./yookassa";

/**
 * Регистрация на вебинары и платные билеты.
 *
 * Деньги за билеты получает сам организатор: он подключает свой магазин ЮKassa (shopId и секретный ключ),
 * кабинет создаёт платежи от имени этого магазина и не участвует в расчётах. Чеки по 54-ФЗ — тоже
 * магазина организатора (можно отключить, если чеки он формирует сам, например в «Мой налог»).
 *
 * Каждый зарегистрированный получает личную ссылку /w/t/<токен>. Для платного вебинара (комната vebinar-p…)
 * она выдаёт короткий JWT зрителя (context.chusoft_webinar.role = "viewer"), без которого mod_chusoft_webinar
 * не пускает в комнату. По переходам по ссылке строится отчёт о посещаемости.
 */

export const REMINDER_DAY_MIN = 24 * 60;
export const REMINDER_HOUR_MIN = 60;
/** Пока билет ждёт оплаты, он занимает место; через столько минут неоплаченный билет освобождается. */
export const PENDING_TICKET_TTL_MIN = 60;
/** JWT зрителя живёт недолго: ссылку из письма можно открыть снова и получить новый. */
export const VIEWER_TOKEN_TTL_SEC = 6 * 60 * 60;
/** Посещение засчитывается, если зритель открыл ссылку не раньше чем за столько минут до начала. */
export const ATTENDANCE_EARLY_MIN = 30;

export interface TicketShop {
  userId: string;
  publicId: string;
  shopId: string;
  sendReceipt: boolean;
  vatCode: number;
}

export type TicketStatus = "pending" | "active" | "canceled";

export interface Ticket {
  publicId: string;
  webinarId: string;
  name: string;
  email: string;
  status: TicketStatus;
  amountRub: number;
  paymentId: string | null;
  joinCount: number;
  firstJoinedAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
}

const TICKET_COLUMNS = `t.public_id AS "publicId", t.webinar_id::text AS "webinarId", t.name, t.email, t.status,
  t.amount_rub AS "amountRub", t.payment_id AS "paymentId", t.join_count AS "joinCount",
  t.first_joined_at AS "firstJoinedAt", t.paid_at AS "paidAt", t.created_at AS "createdAt"`;

/** Создаёт шлюз ЮKassa магазина организатора. Подменяется в тестах. */
export type ShopGatewayFactory = (shopId: string, secretKey: string) => PaymentGateway;

export const defaultShopGateway: ShopGatewayFactory = (shopId, secretKey) => new YooKassaGateway(shopId, secretKey);

// ---------- магазин организатора ----------

export const ShopSchema = z.object({
  shopId: z.string().trim().regex(/^\d{3,12}$/, { error: "shopId — число из личного кабинета ЮKassa" }),
  secretKey: z.string().trim().regex(/^(live|test)_[A-Za-z0-9_-]{10,200}$/, { error: "Секретный ключ начинается с live_ или test_" }),
  sendReceipt: z.boolean(),
  vatCode: z.coerce.number().int().min(1).max(12),
});

export async function getTicketShop(db: Db, userId: string): Promise<TicketShop | null> {
  const rows = await db.query<TicketShop>(
    `SELECT user_id::text AS "userId", public_id AS "publicId", shop_id AS "shopId", send_receipt AS "sendReceipt",
            vat_code AS "vatCode" FROM ticket_shops WHERE user_id = $1`,
    [userId],
  );

  return rows[0] ?? null;
}

/**
 * Сохраняет магазин ЮKassa. Ключ проверяется пробным запросом к API (несуществующий платёж: 404 —
 * ключ подошёл, 401 — нет), затем шифруется.
 */
export async function saveTicketShop(
  db: Db,
  config: AppConfig,
  userId: string,
  input: z.input<typeof ShopSchema>,
  factory: ShopGatewayFactory = defaultShopGateway,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; field?: string; error: string }> {
  if (!encryptionAvailable(config.dataEncryptionKey)) {
    return { ok: false, error: "Продажа билетов пока не настроена на сервере (нет DATA_ENCRYPTION_KEY)." };
  }
  if (!(await getAccount(db, config, userId, now)).plan.features.webinar) {
    return { ok: false, error: "Вебинары доступны на тарифе «Бизнес»." };
  }
  const parsed = ShopSchema.safeParse(input);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    return { ok: false, field: String(issue.path[0] ?? ""), error: issue.message };
  }
  const d = parsed.data;

  try {
    await factory(d.shopId, d.secretKey).getPayment("00000000-0000-0000-0000-000000000000");
  } catch (error) {
    const status = (error as { status?: number }).status;

    if (status === 401 || status === 403) {
      return { ok: false, field: "secretKey", error: "ЮKassa не приняла shopId и ключ. Проверьте их." };
    }
    if (status !== 404 && status !== 400) {
      return { ok: false, error: "Не удалось связаться с ЮKassa, попробуйте позже." };
    }
  }
  await db.query(
    `INSERT INTO ticket_shops (user_id, public_id, shop_id, secret_key_sealed, send_receipt, vat_code, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id) DO UPDATE SET shop_id = EXCLUDED.shop_id, secret_key_sealed = EXCLUDED.secret_key_sealed,
       send_receipt = EXCLUDED.send_receipt, vat_code = EXCLUDED.vat_code, updated_at = EXCLUDED.updated_at`,
    [userId, randomBytes(8).toString("hex"), d.shopId, seal(config.dataEncryptionKey, d.secretKey), d.sendReceipt, d.vatCode, now],
  );

  return { ok: true };
}

export async function removeTicketShop(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM ticket_shops WHERE user_id = $1", [userId]);
}

async function shopGateway(
  db: Db,
  config: AppConfig,
  userId: string,
  factory: ShopGatewayFactory,
): Promise<{ shop: TicketShop; gateway: PaymentGateway } | null> {
  const rows = await db.query<TicketShop & { sealed: string }>(
    `SELECT user_id::text AS "userId", public_id AS "publicId", shop_id AS "shopId", send_receipt AS "sendReceipt",
            vat_code AS "vatCode", secret_key_sealed AS sealed FROM ticket_shops WHERE user_id = $1`,
    [userId],
  );
  const row = rows[0];

  if (!row) {
    return null;
  }
  const { sealed, ...shop } = row;

  return { shop, gateway: factory(shop.shopId, open(config.dataEncryptionKey, sealed)) };
}

/** Адрес для HTTP-уведомлений в настройках магазина ЮKassa организатора. */
export function shopWebhookUrl(config: AppConfig, shop: Pick<TicketShop, "publicId">): string {
  return `${config.appUrl}/api/tickets/webhook/${shop.publicId}`;
}

// ---------- регистрация ----------

export function registrationUrl(config: AppConfig, webinar: Pick<Webinar, "room">): string {
  return `${config.appUrl}/w/${webinar.room}`;
}

export function ticketAccessUrl(config: AppConfig, accessToken: string): string {
  return `${config.appUrl}/w/t/${accessToken}`;
}

async function seatsTaken(db: Db, webinarId: string, now: Date): Promise<number> {
  const rows = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM webinar_tickets
      WHERE webinar_id = $1 AND (status = 'active' OR (status = 'pending' AND created_at > $2))`,
    [webinarId, new Date(now.getTime() - PENDING_TICKET_TTL_MIN * 60_000)],
  );

  return Number(rows[0].n);
}

export type RegistrationState =
  | { open: true; seatsLeft: number | null }
  | { open: false; reason: "closed" | "sold_out" | "past" | "plan" | "shop" };

export async function registrationState(db: Db, config: AppConfig, webinar: Webinar, now = new Date()): Promise<RegistrationState> {
  if (!webinar.registrationOpen) {
    return { open: false, reason: "closed" };
  }
  if (webinar.startsAt && webinar.startsAt.getTime() + 3 * 60 * 60_000 < now.getTime()) {
    return { open: false, reason: "past" };
  }
  if (!(await getAccount(db, config, webinar.ownerUserId, now)).plan.features.webinar) {
    return { open: false, reason: "plan" };
  }
  if (webinar.priceRub > 0 && !(await getTicketShop(db, webinar.ownerUserId))) {
    return { open: false, reason: "shop" };
  }
  if (webinar.ticketLimit === null) {
    return { open: true, seatsLeft: null };
  }
  const left = webinar.ticketLimit - (await seatsTaken(db, webinar.id, now));

  return left > 0 ? { open: true, seatsLeft: left } : { open: false, reason: "sold_out" };
}

export const RegisterSchema = z.object({
  name: z.string().trim().min(1, { error: "Укажите имя" }).max(80),
  email: z.email({ error: "Проверьте email" }).max(200),
});

export type RegisterResult =
  | { ok: true; kind: "registered"; ticket: Ticket }
  | { ok: true; kind: "payment"; ticket: Ticket; confirmationUrl: string }
  | { ok: false; field?: string; error: string };

async function sendTicketMail(config: AppConfig, mailer: Mailer | undefined, webinar: Webinar, ticket: Ticket, accessToken: string) {
  if (!mailer) {
    return;
  }
  const link = ticketAccessUrl(config, accessToken);
  const when = webinar.startsAt ? `${formatMoscow(webinar.startsAt)} по Москве` : "время сообщит организатор";
  const paid = ticket.amountRub > 0;

  try {
    await mailer.send({
      to: ticket.email,
      subject: `${paid ? "Билет" : "Вы зарегистрированы"}: ${webinar.title}`,
      text:
        `Здравствуйте, ${ticket.name}!\n\n${paid ? `Билет на вебинар «${webinar.title}» оплачен (${ticket.amountRub} ₽).` : `Вы зарегистрированы на вебинар «${webinar.title}».`}\n` +
        `Когда: ${when}. Ведущий: ${webinar.ownerName}.\n\nВаша личная ссылка для входа: ${link}\n` +
        `Не пересылайте её: по ней вы входите на вебинар. Напомним за сутки и за час до начала.\n\n— Чусофт встреча`,
      html:
        `<p>Здравствуйте, ${escapeHtml(ticket.name)}!</p>` +
        `<p>${paid ? `Билет на вебинар «${escapeHtml(webinar.title)}» оплачен (${ticket.amountRub} ₽).` : `Вы зарегистрированы на вебинар «${escapeHtml(webinar.title)}».`}<br>` +
        `Когда: ${escapeHtml(when)}. Ведущий: ${escapeHtml(webinar.ownerName)}.</p>` +
        `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
        'border-radius:8px;text-decoration:none">Войти на вебинар</a></p>' +
        '<p style="color:#5b6475">Это ваша личная ссылка — не пересылайте её. Напомним за сутки и за час до начала.</p>',
    });
  } catch (error) {
    console.error("ticket mail failed", ticket.publicId, error);
  }
}

/**
 * Регистрирует зрителя. Бесплатный вебинар — сразу билет и письмо со ссылкой; платный — платёж в ЮKassa
 * организатора, билет активируется после оплаты (processTicketPayment).
 */
export async function registerForWebinar(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  webinar: Webinar,
  input: z.input<typeof RegisterSchema>,
  factory: ShopGatewayFactory = defaultShopGateway,
  now = new Date(),
): Promise<RegisterResult> {
  const parsed = RegisterSchema.safeParse(input);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    return { ok: false, field: String(issue.path[0] ?? ""), error: issue.message };
  }
  const state = await registrationState(db, config, webinar, now);

  if (!state.open) {
    return { ok: false, error: state.reason === "sold_out" ? "Места закончились." : "Регистрация закрыта." };
  }
  const email = normalizeEmail(parsed.data.email);
  // Неоплаченный билет того же адреса старше срока брони — освобождаем, чтобы можно было оплатить заново.
  await db.query(
    `UPDATE webinar_tickets SET status = 'canceled'
      WHERE webinar_id = $1 AND email = $2 AND status = 'pending' AND created_at <= $3`,
    [webinar.id, email, new Date(now.getTime() - PENDING_TICKET_TTL_MIN * 60_000)],
  );
  const existing = await db.query<{ status: TicketStatus }>(
    "SELECT status FROM webinar_tickets WHERE webinar_id = $1 AND email = $2 AND status <> 'canceled'",
    [webinar.id, email],
  );

  if (existing[0]?.status === "active") {
    return { ok: false, field: "email", error: "Этот email уже зарегистрирован — ссылка для входа в письме." };
  }
  if (existing[0]?.status === "pending") {
    return { ok: false, field: "email", error: "Оплата по этому email уже начата. Попробуйте через час или с другим email." };
  }
  const paid = webinar.priceRub > 0;
  const accessToken = randomBytes(24).toString("base64url");
  const rows = await db.query<Ticket>(
    `INSERT INTO webinar_tickets AS t (public_id, webinar_id, name, email, status, amount_rub, access_token_hash, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING ${TICKET_COLUMNS}`,
    [randomBytes(9).toString("base64url"), webinar.id, parsed.data.name, email, paid ? "pending" : "active",
      webinar.priceRub, hashToken(accessToken), now],
  );
  const ticket = rows[0];

  if (!ticket) {
    return { ok: false, field: "email", error: "Этот email уже зарегистрирован." };
  }
  if (!paid) {
    await sendTicketMail(config, mailer, webinar, ticket, accessToken);

    return { ok: true, kind: "registered", ticket };
  }
  const shop = await shopGateway(db, config, webinar.ownerUserId, factory);

  if (!shop) {
    await db.query("UPDATE webinar_tickets SET status = 'canceled' WHERE public_id = $1", [ticket.publicId]);

    return { ok: false, error: "Регистрация закрыта." };
  }
  const description = `Билет на вебинар «${webinar.title}»`.slice(0, 128);

  try {
    const payment = await shop.gateway.createPayment(
      {
        amount: rubToAmount(webinar.priceRub),
        capture: true,
        description,
        confirmation: { type: "redirect", return_url: `${config.appUrl}/w/return/${ticket.publicId}` },
        ...(shop.shop.sendReceipt
          ? {
              receipt: {
                customer: { email },
                items: [
                  {
                    description,
                    quantity: "1.00",
                    amount: rubToAmount(webinar.priceRub),
                    vat_code: shop.shop.vatCode,
                    payment_mode: "full_payment" as const,
                    payment_subject: "service" as const,
                  },
                ],
              },
            }
          : {}),
        // Токен доступа кладём в метаданные платежа зашифрованным: письмо со ссылкой уходит после оплаты.
        metadata: { kind: "ticket", ticket_id: ticket.publicId, access: seal(config.dataEncryptionKey, accessToken) },
      },
      `ticket-${ticket.publicId}`,
    );

    await db.query("UPDATE webinar_tickets SET payment_id = $2 WHERE public_id = $1", [ticket.publicId, payment.id]);

    if (!payment.confirmation?.confirmation_url) {
      throw new Error("no confirmation url");
    }

    return { ok: true, kind: "payment", ticket: { ...ticket, paymentId: payment.id }, confirmationUrl: payment.confirmation.confirmation_url };
  } catch (error) {
    console.error("ticket payment failed", ticket.publicId, error);
    await db.query("UPDATE webinar_tickets SET status = 'canceled' WHERE public_id = $1", [ticket.publicId]);

    return { ok: false, error: "Не удалось создать платёж. Попробуйте позже." };
  }
}

async function ticketWithWebinar(db: Db, where: string, value: string): Promise<(Ticket & { room: string }) | null> {
  const rows = await db.query<Ticket & { room: string }>(
    `SELECT ${TICKET_COLUMNS}, w.room FROM webinar_tickets t JOIN webinars w ON w.id = t.webinar_id WHERE ${where} = $1`,
    [value],
  );

  return rows[0] ?? null;
}

export async function getTicket(db: Db, publicId: string): Promise<(Ticket & { room: string }) | null> {
  return /^[A-Za-z0-9_-]{12}$/.test(publicId) ? ticketWithWebinar(db, "t.public_id", publicId) : null;
}

/**
 * Проверяет платёж билета в ЮKassa организатора и активирует билет. Вызывается из уведомления ЮKassa и
 * со страницы возврата после оплаты. Статус всегда перепроверяется запросом к API.
 */
export async function processTicketPayment(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  ticketPublicId: string,
  loadWebinar: (room: string) => Promise<Webinar | null>,
  factory: ShopGatewayFactory = defaultShopGateway,
  now = new Date(),
): Promise<TicketStatus | null> {
  const ticket = await getTicket(db, ticketPublicId);

  if (!ticket || !ticket.paymentId) {
    return ticket?.status ?? null;
  }
  if (ticket.status !== "pending") {
    return ticket.status;
  }
  const webinar = await loadWebinar(ticket.room);
  const shop = webinar ? await shopGateway(db, config, webinar.ownerUserId, factory) : null;

  if (!webinar || !shop) {
    return ticket.status;
  }
  const payment = await shop.gateway.getPayment(ticket.paymentId);

  if (payment.metadata?.ticket_id !== ticket.publicId) {
    return ticket.status;
  }
  if (payment.status === "succeeded") {
    const updated = await db.query(
      "UPDATE webinar_tickets SET status = 'active', paid_at = $2 WHERE public_id = $1 AND status = 'pending' RETURNING 1",
      [ticket.publicId, now],
    );

    if (updated.length && payment.metadata.access) {
      await sendTicketMail(config, mailer, webinar, { ...ticket, status: "active" }, open(config.dataEncryptionKey, payment.metadata.access));
    }

    return "active";
  }
  if (payment.status === "canceled") {
    await db.query("UPDATE webinar_tickets SET status = 'canceled' WHERE public_id = $1 AND status = 'pending'", [ticket.publicId]);

    return "canceled";
  }

  return "pending";
}

/** Уведомление ЮKassa в адрес магазина организатора: находим билет по id платежа. */
export async function ticketIdByPayment(db: Db, shopPublicId: string, paymentId: string): Promise<string | null> {
  const rows = await db.query<{ id: string }>(
    `SELECT t.public_id AS id FROM webinar_tickets t JOIN webinars w ON w.id = t.webinar_id
       JOIN ticket_shops s ON s.user_id = w.owner_user_id
      WHERE t.payment_id = $1 AND s.public_id = $2`,
    [paymentId, shopPublicId],
  );

  return rows[0]?.id ?? null;
}

// ---------- вход по билету ----------

/**
 * Личная ссылка зрителя: отмечает посещение и отправляет на вебинар. Платный вебинар — с JWT зрителя.
 */
export async function accessWebinar(
  db: Db,
  config: AppConfig,
  accessToken: string,
  loadWebinar: (room: string) => Promise<Webinar | null>,
  now = new Date(),
): Promise<{ url: string } | { error: "invalid" | "pending" | "plan" }> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(accessToken)) {
    return { error: "invalid" };
  }
  const ticket = await ticketWithWebinar(db, "t.access_token_hash", hashToken(accessToken));

  if (!ticket || ticket.status === "canceled") {
    return { error: "invalid" };
  }
  if (ticket.status === "pending") {
    return { error: "pending" };
  }
  const webinar = await loadWebinar(ticket.room);

  if (!webinar) {
    return { error: "invalid" };
  }
  const attendedFrom = webinar.startsAt ? webinar.startsAt.getTime() - ATTENDANCE_EARLY_MIN * 60_000 : 0;

  if (now.getTime() >= attendedFrom) {
    await db.query(
      `UPDATE webinar_tickets SET join_count = join_count + 1, first_joined_at = COALESCE(first_joined_at, $2), last_joined_at = $2
        WHERE public_id = $1`,
      [ticket.publicId, now],
    );
  }
  if (!isPaidWebinarRoom(webinar.room)) {
    return { url: viewerUrl(config, webinar.room) };
  }
  const { plan } = await getAccount(db, config, webinar.ownerUserId, now);

  if (!plan.features.webinar) {
    return { error: "plan" };
  }
  const jwt = await createMeetToken(config, {
    user: { id: `ticket-${ticket.publicId}`, name: ticket.name },
    plan,
    room: webinar.room,
    now,
    moderator: false,
    webinarRole: "viewer",
    ttlSec: VIEWER_TOKEN_TTL_SEC,
  });

  return { url: `${meetingUrl(config, webinar.room, jwt)}#config.preferVisitor=true` };
}

// ---------- напоминания и отчёт ----------

/** Напоминания зарегистрированным за сутки и за час (cron). Письмо без ссылки — ссылка в первом письме. */
export async function sendTicketReminders(db: Db, config: AppConfig, mailer: Mailer | undefined, now = new Date()): Promise<number> {
  if (!mailer) {
    return 0;
  }
  let sent = 0;

  const moscowDate = (d: Date) => d.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });

  for (const [column, minutes, setClause] of [
    ["reminder_day_sent_at", REMINDER_DAY_MIN, "reminder_day_sent_at = $2"],
    // напоминание за час закрывает и суточное, если оно не успело уйти
    ["reminder_hour_sent_at", REMINDER_HOUR_MIN, "reminder_hour_sent_at = $2, reminder_day_sent_at = COALESCE(reminder_day_sent_at, $2)"],
  ] as const) {
    const due = await db.query<{ publicId: string; name: string; email: string; title: string; startsAt: Date; room: string }>(
      `SELECT t.public_id AS "publicId", t.name, t.email, w.title, w.starts_at AS "startsAt", w.room
         FROM webinar_tickets t JOIN webinars w ON w.id = t.webinar_id
        WHERE t.status = 'active' AND t.${column} IS NULL AND w.starts_at > $1 AND w.starts_at <= $2`,
      [now, new Date(now.getTime() + minutes * 60_000)],
    );

    for (const t of due) {
      const claimed = await db.query(
        `UPDATE webinar_tickets SET ${setClause} WHERE public_id = $1 AND ${column} IS NULL RETURNING 1`,
        [t.publicId, now],
      );

      if (!claimed.length) {
        continue;
      }
      const label = column === "reminder_hour_sent_at"
        ? "через час"
        : moscowDate(t.startsAt) === moscowDate(now) ? "сегодня" : "завтра";

      try {
        await mailer.send({
          to: t.email,
          subject: `Вебинар «${t.title}» — ${label}`,
          text:
            `Здравствуйте, ${t.name}!\n\nНапоминаем: вебинар «${t.title}» начнётся ${formatMoscow(t.startsAt)} по Москве.\n` +
            `Войти можно по личной ссылке из письма о регистрации. Если письмо потерялось, зарегистрируйтесь снова с тем же email ` +
            `на странице ${config.appUrl}/w/${t.room} — мы пришлём ссылку ещё раз.\n\n— Чусофт встреча`,
        });
        sent++;
      } catch (error) {
        console.error("ticket reminder failed", t.publicId, error);
      }
    }
  }

  return sent;
}

/**
 * Повторно отправляет личную ссылку зарегистрированному (ссылка в базе не хранится — выдаём новую,
 * старая перестаёт работать).
 */
export async function resendTicketLink(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  webinar: Webinar,
  email: string,
): Promise<boolean> {
  const accessToken = randomBytes(24).toString("base64url");
  const rows = await db.query<Ticket>(
    `UPDATE webinar_tickets AS t SET access_token_hash = $3 WHERE webinar_id = $1 AND email = $2 AND status = 'active'
     RETURNING ${TICKET_COLUMNS}`,
    [webinar.id, normalizeEmail(email), hashToken(accessToken)],
  );

  if (rows[0]) {
    await sendTicketMail(config, mailer, webinar, rows[0], accessToken);
  }

  return rows.length > 0;
}

export interface AttendanceReport {
  registered: number;
  paid: number;
  attended: number;
  revenueRub: number;
  tickets: Ticket[];
}

export async function attendanceReport(db: Db, webinar: Webinar): Promise<AttendanceReport> {
  const tickets = await db.query<Ticket>(
    `SELECT ${TICKET_COLUMNS} FROM webinar_tickets t WHERE t.webinar_id = $1 AND t.status = 'active' ORDER BY t.created_at`,
    [webinar.id],
  );

  return {
    registered: tickets.length,
    paid: tickets.filter(t => t.amountRub > 0).length,
    attended: tickets.filter(t => t.firstJoinedAt).length,
    revenueRub: tickets.reduce((sum, t) => sum + t.amountRub, 0),
    tickets,
  };
}

export function attendanceCsv(report: AttendanceReport): string {
  const cell = (value: string) => {
    const safe = value.replace(/^[=+\-@\t]/, "'$&");

    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const time = (d: Date | null) => (d ? d.toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : "");
  const rows = report.tickets.map(t =>
    [t.name, t.email, time(t.createdAt), t.amountRub ? String(t.amountRub) : "0", t.firstJoinedAt ? "да" : "нет",
      time(t.firstJoinedAt), String(t.joinCount)].map(cell).join(";"),
  );

  return `﻿${["Имя;Email;Регистрация (МСК);Оплачено, ₽;Пришёл;Первый вход (МСК);Входов", ...rows].join("\r\n")}\r\n`;
}

export async function setRegistrationOpen(db: Db, ownerId: string, room: string, open: boolean): Promise<boolean> {
  const rows = await db.query("UPDATE webinars SET registration_open = $3 WHERE room = $1 AND owner_user_id = $2 RETURNING 1", [
    room,
    ownerId,
    open,
  ]);

  return rows.length > 0;
}
