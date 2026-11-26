import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { RegisterWebinarForm } from "../../ui/WebinarForms";

import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";
import { registrationState } from "@/lib/tickets";
import { getWebinarByRoom } from "@/lib/webinars";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ room: string }> }): Promise<Metadata> {
  const webinar = await getWebinarByRoom(await getDb(), (await params).room);

  return { title: webinar ? `${webinar.title} — регистрация на вебинар` : "Вебинар — Чусофт встреча" };
}

const CLOSED: Record<string, string> = {
  closed: "Регистрация закрыта.",
  sold_out: "Места закончились.",
  past: "Вебинар уже прошёл.",
  plan: "Вебинар сейчас недоступен.",
  shop: "Продажа билетов ещё не открыта.",
};

/** Публичная страница регистрации на вебинар (бесплатный или платный). */
export default async function WebinarRegistrationPage({ params }: { params: Promise<{ room: string }> }) {
  const db = await getDb();
  const webinar = await getWebinarByRoom(db, (await params).room);

  if (!webinar) {
    notFound();
  }
  const state = await registrationState(db, getConfig(), webinar);

  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }}>
      <p className="muted" style={{ marginBottom: 4 }}>Вебинар · {webinar.ownerName}</p>
      <h1 style={{ marginTop: 0 }}>{webinar.title}</h1>
      <p>
        {webinar.startsAt ? <b>{formatMoscow(webinar.startsAt)} по Москве</b> : "Время начала сообщит организатор"}
        {webinar.priceRub > 0 ? <> · билет {webinar.priceRub.toLocaleString("ru-RU")} ₽</> : " · вход бесплатный"}
        {state.open && state.seatsLeft !== null ? <> · осталось мест: {state.seatsLeft}</> : null}
      </p>
      <section className="card">
        {state.open ? (
          <RegisterWebinarForm room={webinar.room} priceRub={webinar.priceRub} />
        ) : (
          <p style={{ margin: 0 }} className="muted">{CLOSED[state.reason]}</p>
        )}
      </section>
      <p className="muted" style={{ fontSize: 13, marginTop: 24 }}>
        Смотреть можно в браузере, без установки программ. Работает на <a href="https://chusoft.ru/meet">Чусофт встрече</a>.
      </p>
    </div>
  );
}
