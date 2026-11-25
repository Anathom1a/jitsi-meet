import { notFound } from "next/navigation";

import { type DevMailer, getMailer } from "@/lib/mailer";

export const metadata = { title: "Тестовая почта — Чусофт встреча", robots: { index: false } };

/** Письма, «отправленные» без SMTP. Существует только в разработке. */
export default function DevMailPage() {
  const current = getMailer();

  // Сравниваем по kind, а не instanceof: в dev класс пересоздаётся при перезагрузке модулей.
  if (current.kind !== "dev") {
    notFound();
  }
  const mailer = current as DevMailer;

  return (
    <>
      <h1>Тестовая почта</h1>
      <p className="muted">SMTP не настроен, поэтому письма не уходят, а показываются здесь.</p>
      {mailer.outbox.length === 0 ? <p>Писем пока нет.</p> : null}
      {mailer.outbox.map((mail, index) => (
        <section key={index} className="card" style={{ marginBottom: 16 }}>
          <p className="muted" style={{ marginTop: 0 }}>
            {mail.sentAt.toLocaleString("ru-RU")} → {mail.to}
          </p>
          <h3 style={{ marginTop: 0 }}>
            {mail.subject}
            {mail.icalEvent ? <span className="badge" style={{ marginLeft: 8 }}>📅 {mail.icalEvent.method}</span> : null}
          </h3>
          <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{linkify(mail.text)}</pre>
        </section>
      ))}
    </>
  );
}

function linkify(text: string) {
  return text.split(/(https?:\/\/\S+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a key={i} href={part}>
        {part}
      </a>
    ) : (
      part
    ),
  );
}
