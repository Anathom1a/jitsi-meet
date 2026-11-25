import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Каждый файл поднимает свой PGlite (PostgreSQL в WebAssembly): при параллельном запуске
    // первая миграция может занимать больше стандартных 5 секунд.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
