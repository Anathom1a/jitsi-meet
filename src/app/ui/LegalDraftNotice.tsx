import type { LegalInfo } from "@/lib/legal";

/** Предупреждение, пока не заданы реквизиты. Видно всем — чтобы черновик не опубликовали случайно. */
export function LegalDraftNotice({ legal }: { legal: LegalInfo }) {
  if (legal.missing.length === 0) {
    return null;
  }

  return (
    <div className="alert">
      Черновик: не заполнены {legal.missing.join(", ")} (переменные LEGAL_* и SUPPORT_EMAIL). Перед запуском документ
      должен проверить юрист.
    </div>
  );
}
