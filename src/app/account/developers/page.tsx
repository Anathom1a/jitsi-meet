import Link from "next/link";
import { redirect } from "next/navigation";

import { revokeApiKeyAction } from "../../actions";
import { ApiKeyForm } from "../../ui/ApiKeyForm";

import { API_RATE_LIMIT_PER_MIN, listApiKeys } from "@/lib/apiKeys";
import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { EMBED_PLANS } from "@/lib/embed";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Встраивание на сайт — Чусофт встреча" };

function formatDate(date: Date | null): string {
  return date ? date.toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" }) : "—";
}

export default async function DevelopersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const config = getConfig();
  const db = await getDb();
  const { planId } = await getAccount(db, config, user.id);
  const allowed = EMBED_PLANS.includes(planId);
  const keys = allowed ? await listApiKeys(db, user.id) : [];
  const params = await searchParams;
  const apiUrl = `${config.appUrl}/api/v1/meetings`;

  const serverExample = `// Ваш сервер (Node.js 18+). Ключ — только здесь, не в браузере.
const res = await fetch("${apiUrl}", {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${process.env.CHUSOFT_MEET_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    room: "lesson-42",        // имя комнаты у вас; одинаковое имя — одна встреча
    name: "Анна Петрова",     // как участника увидят остальные
    moderator: true,          // ведущий; для учеников — false
    ttlMinutes: 120,          // срок действия ссылки
  }),
});
const meeting = await res.json(); // { room, domain, url, jwt, expiresAt }`;

  const pageExample = `<div id="meet" style="height: 640px"></div>
<script src="https://${config.meetDomain}/external_api.js"></script>
<script>
  // meeting — ответ вашего сервера (room, domain, jwt)
  const api = new JitsiMeetExternalAPI(meeting.domain, {
    roomName: meeting.room,
    jwt: meeting.jwt,
    parentNode: document.getElementById("meet"),
    lang: "ru",
  });
  api.addListener("readyToClose", () => api.dispose());
</script>`;

  const curlExample = `curl -X POST ${apiUrl} \\
  -H "Authorization: Bearer chm_..." \\
  -H "Content-Type: application/json" \\
  -d '{"room":"demo","name":"Тест","moderator":true}'`;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Встраивание на сайт</h1>
      <p className="muted" style={{ maxWidth: 760 }}>
        Видеовстречи прямо на вашем сайте, в CRM или личном кабинете учеников. Ваш сервер получает через API ссылку
        со встроенным токеном, страница показывает встречу через iframe API. Действуют лимиты и функции вашего тарифа.
      </p>

      {!allowed ? (
        <div className="card">
          <p style={{ marginTop: 0 }}>Встраивание доступно на тарифе «Бизнес».</p>
          <Link href="/account" className="btn">
            Сменить тариф
          </Link>
        </div>
      ) : (
        <>
          {params.notice === "revoked" ? <div className="alert ok">Ключ отозван.</div> : null}
          <section className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>Ключи API</h2>
            <ApiKeyForm />
            {keys.length > 0 ? (
              <table style={{ marginTop: 16 }}>
                <thead>
                  <tr>
                    <th>Название</th>
                    <th>Ключ</th>
                    <th>Создан</th>
                    <th>Последний запрос</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {keys.map(key => (
                    <tr key={key.id}>
                      <td>{key.name}</td>
                      <td>
                        <code>chm_{key.prefix}_…</code>
                      </td>
                      <td>{formatDate(key.createdAt)}</td>
                      <td>{formatDate(key.lastUsedAt)}</td>
                      <td>
                        <form action={revokeApiKeyAction}>
                          <input type="hidden" name="id" value={key.id} />
                          <button type="submit" className="btn-link">
                            Отозвать
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>

          <section className="card legal-code">
            <h2 style={{ marginTop: 0 }}>Как подключить</h2>
            <h3>1. Сервер: создать встречу</h3>
            <pre>
              <code>{serverExample}</code>
            </pre>
            <h3>2. Страница: показать встречу</h3>
            <pre>
              <code>{pageExample}</code>
            </pre>
            <h3>Проверка из командной строки</h3>
            <pre>
              <code>{curlExample}</code>
            </pre>
            <h3>Ответы</h3>
            <ul className="muted">
              <li>
                <code>201</code> — встреча: <code>room</code> (с префиксом вашего аккаунта), <code>domain</code>,{" "}
                <code>url</code> (ссылка для открытия в новой вкладке), <code>jwt</code>, <code>expiresAt</code>;
              </li>
              <li>
                <code>401</code> — неверный или отозванный ключ, <code>403</code> — тариф без встраивания,{" "}
                <code>409</code> — имя занято постоянной комнатой, <code>422</code> — ошибка в запросе,{" "}
                <code>429</code> — больше {API_RATE_LIMIT_PER_MIN} запросов в минуту на ключ.
              </li>
            </ul>
          </section>
        </>
      )}
    </>
  );
}
