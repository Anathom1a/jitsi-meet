import { auditCsv, auditOrgOf, listAudit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

/** Выгрузка журнала действий администратора в CSV (последние 10 000 записей). */
export async function GET() {
  const user = await getCurrentUser();

  if (!user) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const db = await getDb();

  if ((await auditOrgOf(db, user.id)) !== user.id) {
    return new Response("Журнал доступен владельцу команды", { status: 403 });
  }

  return new Response(auditCsv(await listAudit(db, user.id, 10_000)), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="chusoft-meet-audit.csv"',
      "Cache-Control": "no-store",
    },
  });
}
