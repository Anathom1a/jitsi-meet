import { describe, expect, it } from "vitest";

import { days, getLegalInfo } from "./legal";

describe("days", () => {
  it("declines the word in Russian", () => {
    expect([1, 3, 5, 11, 21, 22, 30].map(days)).toEqual([
      "1 день",
      "3 дня",
      "5 дней",
      "11 дней",
      "21 день",
      "22 дня",
      "30 дней",
    ]);
  });
});

describe("legal info", () => {
  it("shows placeholders and lists missing details", () => {
    const info = getLegalInfo({});

    expect(info.name).toBe("[наименование]");
    expect(info.missing).toEqual(["наименование", "ИНН", "ОГРН / ОГРНИП", "адрес", "email поддержки", "дата редакции"]);
  });

  it("uses values from the environment", () => {
    const info = getLegalInfo({
      LEGAL_NAME: " ООО «Пример» ",
      LEGAL_INN: "0000000000",
      LEGAL_OGRN: "0000000000000",
      LEGAL_ADDRESS: "г. Москва",
      SUPPORT_EMAIL: "support@example.ru",
      LEGAL_EFFECTIVE_DATE: "1 декабря 2026 г.",
    });

    expect(info.name).toBe("ООО «Пример»");
    expect(info.missing).toEqual([]);
  });
});
