import type { Db } from "./db";

/**
 * Журнал действий администратора компании: что делали владелец тарифа «Бизнес» и система
 * с командой, доменами, брендингом, ключами API и подпиской. Журнал ведётся по «организации» —
 * владельцу команды (или самому пользователю, если команды нет). Хранится AUDIT_RETENTION_DAYS.
 */
export const AUDIT_RETENTION_DAYS = 365;
export const AUDIT_PAGE_SIZE = 200;

export const AUDIT_ACTIONS = {
  "team.created": "Создана команда",
  "team.renamed": "Команда переименована",
  "team.deleted": "Команда удалена",
  "team.invite_sent": "Отправлено приглашение",
  "team.invite_revoked": "Приглашение отозвано",
  "team.member_joined": "Сотрудник принял приглашение",
  "team.member_joined_domain": "Сотрудник вошёл по корпоративной почте",
  "team.member_removed": "Сотрудник исключён",
  "team.member_left": "Сотрудник вышел из команды",
  "domain.added": "Добавлен домен",
  "domain.verified": "Домен подтверждён",
  "domain.removed": "Домен удалён",
  "domain.auto_join": "Изменён автоматический вход по домену",
  "branding.saved": "Изменён брендинг",
  "branding.image_removed": "Удалена картинка брендинга",
  "branding.reset": "Брендинг сброшен",
  "api_key.created": "Создан ключ API",
  "api_key.revoked": "Отозван ключ API",
  "subscription.auto_renew": "Изменено автопродление",
  "webinar.created": "Создан вебинар",
  "webinar.deleted": "Удалён вебинар",
  "tickets.shop_saved": "Подключён магазин ЮKassa для билетов",
  "tickets.shop_removed": "Отключён магазин ЮKassa для билетов",
  "crm.connected": "Подключена CRM",
  "crm.disconnected": "Отключена CRM",
  "call_widget.saved": "Изменена кнопка «Позвонить нам»",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export interface AuditEntry {
  id: string;
  action: AuditAction;
  actorName: string | null;
  actorEmail: string | null;
  details: string | null;
  ip: string | null;
  createdAt: Date;
}

/** Организация пользователя для журнала: владелец его команды или он сам. */
export async function auditOrgOf(db: Db, userId: string): Promise<string> {
  const rows = await db.query<{ owner: string }>(
    `SELECT t.owner_user_id::text AS owner FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1`,
    [userId],
  );

  return rows[0]?.owner ?? userId;
}

/**
 * Записывает действие. Ошибка записи не срывает само действие: журнал вспомогательный.
 * actorId null — действие системы (например, вход сотрудника по домену).
 */
export async function logAudit(
  db: Db,
  entry: { orgId?: string; actorId: string | null; action: AuditAction; details?: string | null; ip?: string | null },
  now = new Date(),
): Promise<void> {
  try {
    const orgId = entry.orgId ?? (entry.actorId ? await auditOrgOf(db, entry.actorId) : null);

    if (!orgId) {
      return;
    }
    await db.query(
      "INSERT INTO audit_log (org_user_id, actor_user_id, action, details, ip, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [orgId, entry.actorId, entry.action, entry.details?.slice(0, 500) ?? null, entry.ip ?? null, now],
    );
  } catch (error) {
    console.error("audit log failed", entry.action, error);
  }
}

export async function listAudit(db: Db, orgId: string, limit = AUDIT_PAGE_SIZE): Promise<AuditEntry[]> {
  return db.query<AuditEntry>(
    `SELECT a.id::text AS id, a.action, u.name AS "actorName", u.email AS "actorEmail", a.details, a.ip,
            a.created_at AS "createdAt"
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE a.org_user_id = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT $2`,
    [orgId, limit],
  );
}

export function auditLabel(action: string): string {
  return action in AUDIT_ACTIONS ? AUDIT_ACTIONS[action as AuditAction] : action;
}

/** CSV журнала (UTF-8 с BOM, «;» — так его открывает Excel с русской локалью). */
export function auditCsv(entries: AuditEntry[]): string {
  const cell = (value: string) => (/[";\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const rows = entries.map((e) =>
    [
      e.createdAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }),
      e.actorName ? `${e.actorName} <${e.actorEmail}>` : "Система",
      auditLabel(e.action),
      e.details ?? "",
      e.ip ?? "",
    ]
      .map((v) => cell(v.replace(/^[=+\-@\t]/, "'$&")))
      .join(";"),
  );

  return `﻿${["Время (МСК);Кто;Действие;Подробности;IP", ...rows].join("\r\n")}\r\n`;
}

export async function pruneAudit(db: Db, now = new Date()): Promise<number> {
  const rows = await db.query("DELETE FROM audit_log WHERE created_at < $1 RETURNING 1", [
    new Date(now.getTime() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000),
  ]);

  return rows.length;
}
