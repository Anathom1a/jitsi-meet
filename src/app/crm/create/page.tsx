import type { Metadata } from "next";
import Link from "next/link";

import { createCrmMeetingAction } from "../../actions";

import { getConfig } from "@/lib/config";
import { CRM_NAMES, getCrmConnection, parseCrmEntity } from "@/lib/crm";
import { getDb } from "@/lib/db";
import { meetingUrl, sanitizeRoomName } from "@/lib/meet";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Видеовстреча из CRM — Чусофт встреча", robots: { index: false } };

const ENTITY_NAMES = { deal: "сделки", lead: "сделки", contact: "контакта" } as const;

/**
 * Кнопка «Создать видеовстречу» из карточки CRM открывает эту страницу. Встреча создаётся кнопкой (POST):
 * переход по ссылке сам ничего не создаёт и не пишет в CRM.
 */
export default async function CrmCreatePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const str = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const user = await getCurrentUser();

  if (!user) {
    return (
      <div className="card auth">
        <h1>Войдите в кабинет</h1>
        <p className="muted">
          Встречу создаёт ваш аккаунт Чусофт встречи. Войдите в кабинет в этом браузере и нажмите кнопку в CRM ещё раз.
        </p>
        <a href="/login" target="_blank" rel="noopener" className="btn">Войти</a>
      </div>
    );
  }
  const config = getConfig();
  const done = sanitizeRoomName(str("done"));

  if (done && done === str("done")) {
    return (
      <div className="card auth">
        <h1>Встреча создана</h1>
        <p>Ссылка для клиента:</p>
        <code style={{ wordBreak: "break-all", userSelect: "all" }}>{meetingUrl(config, done)}</code>
        <p className="muted">
          {str("commented") === "1"
            ? "Ссылка сохранена в карточке CRM. Запись и конспект встречи появятся там же."
            : "Не удалось написать в карточку CRM — отправьте ссылку клиенту сами."}
        </p>
        <a href={`/meet/${done}`} className="btn">Войти во встречу</a>
      </div>
    );
  }
  const db = await getDb();
  const connection = await getCrmConnection(db, str("c"));
  const entity = connection ? parseCrmEntity(connection.kind, str("type"), str("id")) : null;

  if (!connection || connection.userId !== user.id || !entity) {
    return (
      <div className="card auth">
        <h1>Не получилось</h1>
        <p className="muted">
          Ссылка не подходит к вашему аккаунту. Войдите в кабинет под тем же аккаунтом, к которому подключена CRM.
        </p>
        <Link href="/account/integrations" className="btn btn-secondary">Интеграции</Link>
      </div>
    );
  }

  return (
    <div className="card auth">
      <h1>Видеовстреча из {CRM_NAMES[connection.kind]}</h1>
      <p>
        Создать встречу для {ENTITY_NAMES[entity.type]} №{entity.id}? Ссылка для клиента сохранится в карточке.
      </p>
      <form action={createCrmMeetingAction}>
        <input type="hidden" name="c" value={connection.publicId} />
        <input type="hidden" name="type" value={entity.type} />
        <input type="hidden" name="id" value={entity.id} />
        <button type="submit" className="btn">Создать встречу</button>
      </form>
    </div>
  );
}
