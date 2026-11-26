import type { Metadata } from "next";

import { CallWaiting } from "../../../ui/CallForms";

export const metadata: Metadata = { title: "Соединяем… — Чусофт встреча", referrer: "no-referrer", robots: { index: false } };

export default async function CallWaitingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  return (
    <div className="card auth">
      <h1>Видеозвонок</h1>
      <CallWaiting token={token} />
    </div>
  );
}
