/**
 * Реквизиты для оферты и политики конфиденциальности. Задаются переменными
 * окружения; пока они не заполнены, страницы показывают предупреждение.
 */
export interface LegalInfo {
  /** Полное наименование: «ИП Иванов Иван Иванович» или «ООО «Чусофт»» */
  name: string;
  inn: string;
  /** ОГРН для ООО или ОГРНИП для ИП */
  ogrn: string;
  address: string;
  supportEmail: string;
  /** Дата текущей редакции документов, например «1 декабря 2026 г.» */
  effectiveDate: string;
  /** Названия незаполненных реквизитов */
  missing: string[];
}

const FIELDS = [
  ["name", "LEGAL_NAME", "наименование"],
  ["inn", "LEGAL_INN", "ИНН"],
  ["ogrn", "LEGAL_OGRN", "ОГРН / ОГРНИП"],
  ["address", "LEGAL_ADDRESS", "адрес"],
  ["supportEmail", "SUPPORT_EMAIL", "email поддержки"],
  ["effectiveDate", "LEGAL_EFFECTIVE_DATE", "дата редакции"],
] as const;

/** «1 день», «3 дня», «30 дней». */
export function days(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11 ? "день" : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? "дня" : "дней";

  return `${n} ${word}`;
}

export function getLegalInfo(env: Record<string, string | undefined> = process.env): LegalInfo {
  const info = { missing: [] as string[] } as unknown as LegalInfo;

  for (const [key, envName, label] of FIELDS) {
    const value = env[envName]?.trim();

    info[key] = value || `[${label}]`;
    if (!value) {
      info.missing.push(label);
    }
  }

  return info;
}
