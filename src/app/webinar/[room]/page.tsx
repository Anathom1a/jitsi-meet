import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { deleteWebinarAction, removeSpeakerAction } from "../../actions";
import { AddSpeakerForm } from "../../ui/WebinarForms";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";
import { getCurrentUser } from "@/lib/session";
import { getWebinarByRoom, MAX_SPEAKERS, viewerUrl, webinarRole } from "@/lib/webinars";

export const metadata: Metadata = {
  title: "Вебинар — Чусофт встреча",
  robots: { index: false },
};

const ERRORS: Record<string, string> = {
  plan_required: "У организатора закончился тариф «Бизнес» — вебинар сейчас недоступен.",
  unverified: "Подтвердите email в кабинете: спикера система узнаёт по подтверждённому адресу.",
};

export default async function WebinarPage({
  params,
  searchParams,
}: {
  params: Promise<{ room: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { room } = await params;
  const db = await getDb();
  const webinar = await getWebinarByRoom(db, room);

  if (!webinar) {
    notFound();
  }
  const user = await getCurrentUser();
  const role = webinarRole(webinar, user);
  const config = getConfig();
  const viewerLink = viewerUrl(config, webinar.room);
  const query = await searchParams;
  const error = typeof query.error === "string" ? ERRORS[query.error] : undefined;

  return (
    <>
      {role === "host" ? (
        <p>
          <Link href="/account/webinars">← Вебинары</Link>
        </p>
      ) : null}
      <h1>{webinar.title}</h1>
      <p className="muted">
        Вебинар {webinar.ownerName}
        {webinar.startsAt ? ` · ${formatMoscow(webinar.startsAt)} (МСК)` : ""}
      </p>
      {error ? <div className="alert">{error}</div> : null}

      {role === "host" ? (
        <>
          <section className="card" style={{ marginBottom: 20 }}>
            <a href={`/webinar/${webinar.room}/join`} className="btn">
              Начать вебинар
            </a>
            <h2>Ссылка для зрителей</h2>
            <p className="muted">
              Отправьте её зрителям или опубликуйте: регистрация не нужна. До начала вебинара зрители увидят, что
              он ещё не начался.
            </p>
            <code style={{ wordBreak: "break-all", userSelect: "all" }}>{viewerLink}</code>
          </section>

          <section className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginTop: 0 }}>Спикеры</h2>
            <p className="muted">
              Входят на этой странице с подтверждённым email из списка. Ссылка для спикеров:{" "}
              <code style={{ userSelect: "all" }}>{`${config.appUrl}/webinar/${webinar.room}`}</code>
            </p>
            {webinar.speakers.length ? (
              <table>
                <tbody>
                  {webinar.speakers.map(email => (
                    <tr key={email}>
                      <td>{email}</td>
                      <td>
                        <form action={removeSpeakerAction}>
                          <input type="hidden" name="room" value={webinar.room} />
                          <input type="hidden" name="email" value={email} />
                          <button type="submit" className="btn-link">
                            Убрать
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">Пока выступаете только вы.</p>
            )}
            <AddSpeakerForm room={webinar.room} disabled={webinar.speakers.length >= MAX_SPEAKERS} />
          </section>

          <form action={deleteWebinarAction}>
            <input type="hidden" name="room" value={webinar.room} />
            <button type="submit" className="btn-link">
              Удалить вебинар
            </button>
          </form>
        </>
      ) : role === "speaker" ? (
        <section className="card" style={{ maxWidth: 720 }}>
          <p style={{ marginTop: 0 }}>Вы спикер этого вебинара и выступаете вместе с организатором.</p>
          <a href={`/webinar/${webinar.room}/join`} className="btn">
            Войти спикером
          </a>
        </section>
      ) : role === "speaker_unverified" ? (
        <section className="card" style={{ maxWidth: 720 }}>
          <p style={{ marginTop: 0 }}>{ERRORS.unverified}</p>
          <Link href="/account" className="btn">
            Подтвердить email
          </Link>
        </section>
      ) : (
        <section className="card" style={{ maxWidth: 720 }}>
          <p style={{ marginTop: 0 }}>Смотрите вебинар в браузере, без регистрации.</p>
          <a href={viewerLink} className="btn">
            Смотреть вебинар
          </a>
          {user ? null : (
            <p className="muted" style={{ marginBottom: 0 }}>
              Вы спикер? <Link href={`/login?room=${webinar.room}`}>Войдите</Link> с адресом из приглашения.
            </p>
          )}
        </section>
      )}
    </>
  );
}
