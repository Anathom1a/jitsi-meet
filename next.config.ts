import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Драйверы БД загружаются в Node.js как есть, без сборки бандлером
  // (PGlite содержит WebAssembly и файлы данных).
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
};

export default nextConfig;
