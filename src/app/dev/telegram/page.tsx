import { notFound } from "next/navigation";

import { simulateTelegram } from "../../actions";

import { getTelegram, type MockTelegramClient } from "@/lib/telegram/client";

export const metadata = { title: "Симулятор Telegram — Чусофт встреча", robots: { index: false } };

/** Симулятор бота в разработке: без TELEGRAM_BOT_TOKEN сообщения бота показываются здесь. */
export default async function DevTelegramPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const current = getTelegram();

  // По kind, а не instanceof: в dev класс пересоздаётся при перезагрузке модулей.
  if (current.kind !== "mock") {
    notFound();
  }
  const telegram = current as MockTelegramClient;
  const params = await searchParams;
  const start = typeof params.start === "string" ? params.start : "";
  const chatId = typeof params.chat === "string" && /^\d+$/.test(params.chat) ? params.chat : "1000001";
  const messages = telegram.sent.filter(m => String(m.chatId) === chatId).slice(0, 20);

  return (
    <>
      <h1>Симулятор Telegram-бота</h1>
      <p className="muted">
        TELEGRAM_BOT_TOKEN не задан: бот отвечает здесь. Чат №{chatId}, пользователь @dev_tester.
      </p>
      <form action={simulateTelegram} className="row" style={{ marginBottom: 20 }}>
        <input type="hidden" name="chatId" value={chatId} />
        <input type="text" name="text" defaultValue={start ? `/start ${start}` : "/vstrecha"} style={{ flex: 1 }} />
        <button type="submit" className="btn">
          Отправить боту
        </button>
      </form>
      {messages.length === 0 ? <p className="muted">Ответов пока нет.</p> : null}
      {messages.map((m, i) => (
        <section key={i} className="card" style={{ marginBottom: 12 }}>
          <p className="muted" style={{ marginTop: 0 }}>
            {m.at.toLocaleTimeString("ru-RU")}
          </p>
          <div style={{ whiteSpace: "pre-wrap" }} dangerouslySetInnerHTML={{ __html: m.text }} />
          {m.buttons?.map((row, r) => (
            <div key={r} className="row" style={{ marginTop: 8 }}>
              {row.map(b => (
                <a key={b.url} href={b.url} className="btn btn-secondary">
                  {b.text}
                </a>
              ))}
            </div>
          ))}
        </section>
      ))}
    </>
  );
}
