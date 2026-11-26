import Link from "next/link";
import { redirect } from "next/navigation";

import { disconnectCrmAction } from "../../actions";
import { AmoForm, BitrixForm } from "../../ui/CrmForms";

import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { bitrixAppUrls, listCrmConnections } from "@/lib/crm";
import { getDb } from "@/lib/db";
import { encryptionAvailable } from "@/lib/secretBox";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Интеграции с CRM — Чусофт встреча" };

export default async function IntegrationsPage() {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const config = getConfig();
  const [ account, connections ] = await Promise.all([ getAccount(db, config, user.id), listCrmConnections(db, user.id) ]);
  const bitrix = connections.find(c => c.kind === "bitrix24");
  const amo = connections.find(c => c.kind === "amocrm");
  const urls = bitrix ? bitrixAppUrls(config, bitrix) : null;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Интеграции с CRM</h1>
      <p className="muted">
        Кнопка «Создать видеовстречу» в карточке сделки: ссылка для клиента сразу появляется в карточке, а после
        встречи туда же приходят запись и ИИ-конспект (когда они включены).
      </p>

      {!account.plan.features.crm ? (
        <section className="card">
          <p style={{ marginTop: 0 }} className="muted">Интеграции доступны на тарифах «Про» и «Бизнес».</p>
          <Link href="/account" className="btn">Выбрать тариф</Link>
        </section>
      ) : !encryptionAvailable(config.dataEncryptionKey) ? (
        <section className="card">
          <p style={{ margin: 0 }} className="muted">Интеграции пока не настроены на сервере.</p>
        </section>
      ) : (
        <div className="grid-2">
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Битрикс24</h2>
            {bitrix && urls ? (
              <>
                <p>
                  Подключён портал <b>{bitrix.host}</b>.
                </p>
                <p>Чтобы в карточках появилась кнопка, добавьте локальное приложение:</p>
                <ol className="muted" style={{ paddingLeft: 18 }}>
                  <li>Битрикс24 → «Разработчикам» → «Другое» → «Локальное приложение».</li>
                  <li>Тип — серверное, с интерфейсом. Права: «CRM» и «Встраивание приложений» (placement).</li>
                  <li>
                    Путь вашего обработчика: <code style={{ wordBreak: "break-all" }}>{urls.handler}</code>
                  </li>
                  <li>
                    Путь для первоначальной установки: <code style={{ wordBreak: "break-all" }}>{urls.install}</code>
                  </li>
                  <li>Сохраните и откройте приложение — кнопка «Создать видеовстречу» появится в меню карточек сделок, лидов и контактов.</li>
                </ol>
                <form action={disconnectCrmAction}>
                  <input type="hidden" name="kind" value="bitrix24" />
                  <button type="submit" className="btn-link">Отключить Битрикс24</button>
                </form>
              </>
            ) : (
              <>
                <p className="muted">
                  Создайте входящий вебхук: Битрикс24 → «Разработчикам» → «Другое» → «Входящий вебхук», права «CRM».
                  Вебхук хранится зашифрованным и нужен, чтобы писать комментарии в карточки.
                </p>
                <BitrixForm />
              </>
            )}
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>amoCRM</h2>
            {amo ? (
              <>
                <p>
                  Подключён аккаунт <b>{amo.host}</b>.
                </p>
                <p>Чтобы в карточке сделки появилась кнопка, загрузите виджет:</p>
                <ol className="muted" style={{ paddingLeft: 18 }}>
                  <li>
                    Скачайте <a href="/account/integrations/amocrm-widget">архив виджета</a>.
                  </li>
                  <li>В amoCRM: «amoМаркет» → «⋯» → «Создать интеграцию» → загрузите архив в ту же интеграцию, где выпущен токен.</li>
                  <li>Установите виджет — кнопка «Создать видеовстречу» появится справа в карточке сделки.</li>
                </ol>
                <form action={disconnectCrmAction}>
                  <input type="hidden" name="kind" value="amocrm" />
                  <button type="submit" className="btn-link">Отключить amoCRM</button>
                </form>
              </>
            ) : (
              <>
                <p className="muted">
                  Создайте приватную интеграцию: «amoМаркет» → «⋯» → «Создать интеграцию», затем на вкладке «Ключи»
                  сгенерируйте долгосрочный токен. Токен хранится зашифрованным.
                </p>
                <AmoForm />
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
