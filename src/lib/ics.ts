/**
 * Генерация iCalendar (RFC 5545) для приглашений и подписки на календарь.
 * Время — в UTC (…Z), строки длиннее 75 октетов переносятся, спецсимволы экранируются.
 */

export interface IcsEvent {
  uid: string;
  sequence: number;
  title: string;
  description: string;
  url: string;
  startsAt: Date;
  durationMin: number;
  organizer: { name: string; email: string };
  attendees: string[];
  canceled: boolean;
  /** Напоминание в календаре за N минут (0 — без напоминания). */
  alarmMin?: number;
}

export function icsDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Экранирование TEXT-значений: \ ; , и переводы строк. */
export function icsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Перенос строк по 75 октетов (UTF-8) с продолжением через пробел; многобайтные символы не режутся. */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = "";
  let size = 0;

  for (const char of line) {
    const bytes = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;

    if (size + bytes > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);

  return parts.join("\r\n ");
}

/** Параметр (CN) в кавычках: кавычки внутри запрещены стандартом. */
function paramText(value: string): string {
  return `"${value.replace(/"/g, "'")}"`;
}

function eventLines(event: IcsEvent, stamp: Date): string[] {
  const end = new Date(event.startsAt.getTime() + event.durationMin * 60_000);
  const lines = [
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${icsDate(stamp)}`,
    `DTSTART:${icsDate(event.startsAt)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(event.title)}`,
    `DESCRIPTION:${icsText(event.description)}`,
    `LOCATION:${icsText(event.url)}`,
    `URL:${event.url}`,
    `ORGANIZER;CN=${paramText(event.organizer.name)}:mailto:${event.organizer.email}`,
    ...event.attendees.map(email => `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${email}`),
    `STATUS:${event.canceled ? "CANCELLED" : "CONFIRMED"}`,
  ];

  if (event.alarmMin && !event.canceled) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${icsText(event.title)}`,
      `TRIGGER:-PT${event.alarmMin}M`,
      "END:VALARM",
    );
  }
  lines.push("END:VEVENT");

  return lines;
}

/**
 * Календарь из событий. METHOD=REQUEST/CANCEL — приглашение и отмена по почте,
 * PUBLISH — подписка (ленту читает календарь по ссылке).
 */
export function buildCalendar(
  events: IcsEvent[],
  options: { method: "REQUEST" | "CANCEL" | "PUBLISH"; name?: string; now?: Date },
): string {
  const stamp = options.now ?? new Date();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Chusoft//Chusoft Meet//RU",
    "CALSCALE:GREGORIAN",
    `METHOD:${options.method}`,
    ...(options.name ? [ `X-WR-CALNAME:${icsText(options.name)}`, "X-WR-TIMEZONE:Europe/Moscow" ] : []),
    ...events.flatMap(event => eventLines(event, stamp)),
    "END:VCALENDAR",
  ];

  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
