import { DAY_MS } from "@/lib/subscription";

export const PERIODS: Record<string, { days: number; title: string }> = {
  "7": { days: 7, title: "7 дней" },
  "30": { days: 30, title: "30 дней" },
  "90": { days: 90, title: "90 дней" },
  "365": { days: 365, title: "год" },
};

/** Период отчёта: последние N дней (по умолчанию 30). */
export function periodRange(value: string | null | undefined, now = new Date()) {
  const key = value && PERIODS[value] ? value : "30";

  return {
    key,
    label: `${PERIODS[key].days}d`,
    from: new Date(now.getTime() - PERIODS[key].days * DAY_MS),
    to: new Date(now.getTime() + 60_000),
  };
}
