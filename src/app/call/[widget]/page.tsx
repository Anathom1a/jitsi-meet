import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { StartCallForm } from "../../ui/CallForms";

import { getCallWidgetByPublicId } from "@/lib/callWidget";
import { getDb } from "@/lib/db";

export const metadata: Metadata = { title: "Видеозвонок — Чусофт встреча", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Окно звонка, которое открывает кнопка «Позвонить нам» на сайте клиента. */
export default async function CallPage({
  params,
  searchParams,
}: {
  params: Promise<{ widget: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const widget = await getCallWidgetByPublicId(await getDb(), (await params).widget);

  if (!widget) {
    notFound();
  }
  const page = (await searchParams).page;

  return (
    <div className="card auth">
      <h1>{widget.title}</h1>
      {widget.enabled ? (
        <StartCallForm widget={widget.publicId} page={typeof page === "string" ? page.slice(0, 500) : ""} />
      ) : (
        <p className="muted">Звонки сейчас не принимаются.</p>
      )}
    </div>
  );
}
