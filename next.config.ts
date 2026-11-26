import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Драйверы БД загружаются в Node.js как есть, без сборки бандлером
  // (PGlite содержит WebAssembly и файлы данных).
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  experimental: {
    // Загрузка логотипа и фона брендинга (до 2 МБ) идёт через server action.
    serverActions: { bodySizeLimit: "3mb" },
  },
};

export default nextConfig;
