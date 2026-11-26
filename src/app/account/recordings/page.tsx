import Link from "next/link";
import { redirect } from "next/navigation";

import { deleteRecordingAction } from "../../actions";

import { getAccount } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatDate } from "@/lib/notifications";
import { availableFeatures } from "@/lib/plans";
import { formatDuration, formatSize, listRecordings, recordingsEnabled } from "@/lib/recordings";
import { getCurrentUser } from "@/lib/session";

export const metadata = { title: "Записи встреч — Чусофт встреча" };

const NOTICES: Record<string, { ok: boolean; text: string }> = {
  deleted: { ok: true, text: "Запись удалена." },
  missing: { ok: false, text: "Запись не найдена — возможно, она уже удалена." },
  "delete-failed": { ok: false, text: "Не удалось удалить запись из хранилища. Попробуйте позже." },
};

function formatDateTime(date: Date): string {
  return date.toLocaleString("ru-RU", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow",
  });
}

export default async function RecordingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }
  const db = await getDb();
  const config = getConfig();
  const [account, recordings] = await Promise.all([getAccount(db, config, user.id), listRecordings(db, user.id)]);
  const features = availableFeatures(account.plan, config.serverFeatures);
  const params = await searchParams;
  const notice = typeof params.notice === "string" ? NOTICES[params.notice] : undefined;

  return (
    <>
      <p>
        <Link href="/account">← Кабинет</Link>
      </p>
      <h1>Записи встреч</h1>
      {notice ? <div className={`alert ${notice.ok ? "ok" : "error"}`}>{notice.text}</div> : null}

      {!recordingsEnabled(config) ? (
        <section className="card">
          <p style={{ marginTop: 0 }} className="muted">
            Запись встреч пока не подключена. Мы сообщим, когда она появится.
          </p>
        </section>
      ) : (
        <p className="muted">
          {features.recording
            ? `Запись включает организатор кнопкой «Начать запись» во встрече. Записи хранятся ${account.plan.recordingDays} дней` +
              `${features.summary ? ", к каждой строится ИИ-конспект" : ""}. Перед записью предупредите участников.`
            : "Запись доступна на тарифах «Про» и «Бизнес». Здесь появятся и записи, которые сделали в ваших комнатах другие организаторы."}
        </p>
      )}

      {recordings.length === 0 ? (
        recordingsEnabled(config) ? <p className="muted">Записей пока нет.</p> : null
      ) : (
        recordings.map((rec) => (
          <section key={rec.id} className="card" style={{ marginBottom: 16 }}>
            <div className="row" style={{ justifyContent: "space-between", gap: 16 }}>
              <span>
                <b>{rec.room}</b>
                <span className="muted">
                  {" "}
                  — {formatDateTime(rec.startedAt ?? rec.createdAt)}, {formatDuration(rec.durationSec)}, {formatSize(rec.sizeBytes)}
                </span>
                <br />
                <small className="muted">Хранится до {formatDate(rec.expiresAt)}</small>
              </span>
              <span className="row" style={{ gap: 12 }}>
                <a href={`/account/recordings/${rec.id}/download`} className="btn btn-secondary">
                  Скачать
                </a>
                <form action={deleteRecordingAction}>
                  <input type="hidden" name="id" value={rec.id} />
                  <button type="submit" className="btn-link">
                    Удалить
                  </button>
                </form>
              </span>
            </div>
            {rec.summaryStatus === "done" && rec.summary ? (
              <details style={{ marginTop: 12 }}>
                <summary>ИИ-конспект</summary>
                <div style={{ whiteSpace: "pre-wrap", marginTop: 8 }}>{rec.summary}</div>
                {rec.transcript ? (
                  <details style={{ marginTop: 8 }}>
                    <summary className="muted">Расшифровка</summary>
                    <div style={{ whiteSpace: "pre-wrap", marginTop: 8 }} className="muted">
                      {rec.transcript}
                    </div>
                  </details>
                ) : null}
              </details>
            ) : rec.summaryStatus === "pending" || rec.summaryStatus === "processing" ? (
              <p className="muted" style={{ marginBottom: 0 }}>
                ИИ-конспект готовится — пришлём письмо.
              </p>
            ) : rec.summaryStatus === "failed" ? (
              <p className="muted" style={{ marginBottom: 0 }}>
                Конспект не получился: {rec.summaryError ?? "ошибка распознавания"}.
              </p>
            ) : null}
          </section>
        ))
      )}
    </>
  );
}
