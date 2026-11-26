import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { BookForm } from "../../ui/BookingForms";

import { getAccount } from "@/lib/billing";
import { availableSlots, formatDay, formatTime, getBookingPageBySlug } from "@/lib/booking";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatMoscow } from "@/lib/schedule";
import { getUserById } from "@/lib/users";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const page = await getBookingPageBySlug(await getDb(), (await params).slug);

  return { title: page ? `${page.title} — запись онлайн` : "Запись онлайн — Чусофт встреча" };
}

export default async function PublicBookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const db = await getDb();
  const page = await getBookingPageBySlug(db, slug);

  if (!page) {
    notFound();
  }
  const [ specialist, account ] = await Promise.all([ getUserById(db, page.userId), getAccount(db, getConfig(), page.userId) ]);
  const open = page.enabled && specialist !== null && account.plan.features.booking;
  const days = open ? await availableSlots(db, page) : [];
  const selected = (await searchParams).t;
  const chosen = typeof selected === "string" ? days.flatMap(d => d.slots).find(s => s.toISOString() === selected) : undefined;

  return (
    <div style={{ maxWidth: 820, margin: "0 auto" }}>
      <h1 style={{ marginBottom: 4 }}>{page.title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {specialist?.name} · {page.durationMin} мин · видеовстреча в браузере, время московское
      </p>
      {page.description ? <p style={{ whiteSpace: "pre-line" }}>{page.description}</p> : null}

      {!open ? (
        <section className="card">
          <p style={{ margin: 0 }} className="muted">Запись сейчас закрыта.</p>
        </section>
      ) : chosen ? (
        <section className="card" style={{ maxWidth: 520 }}>
          <p style={{ marginTop: 0 }}>
            <b>{formatMoscow(chosen)}</b> · <Link href={`/book/${page.slug}`}>выбрать другое время</Link>
          </p>
          <BookForm slug={page.slug} startsAt={chosen.toISOString()} label={formatMoscow(chosen)} />
        </section>
      ) : days.length ? (
        <section className="card">
          {typeof selected === "string" ? <div className="alert">Это время уже занято — выберите другое.</div> : null}
          {days.map(day => (
            <div key={day.date.toISOString()} style={{ marginBottom: 16 }}>
              <h3 style={{ margin: "0 0 8px" }}>{formatDay(day.date)}</h3>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {day.slots.map(slot => (
                  <Link
                    key={slot.toISOString()}
                    href={`/book/${page.slug}?t=${encodeURIComponent(slot.toISOString())}`}
                    className="btn btn-secondary"
                  >
                    {formatTime(slot)}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </section>
      ) : (
        <section className="card">
          <p style={{ margin: 0 }} className="muted">Свободного времени пока нет — загляните позже.</p>
        </section>
      )}
      <p className="muted" style={{ fontSize: 13, marginTop: 24 }}>
        Работает на <a href="https://chusoft.ru/meet">Чусофт встрече</a>.
      </p>
    </div>
  );
}
