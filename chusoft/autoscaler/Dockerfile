# Автоскейлер видеомостов Чусофт встречи. Зависимостей нет — только Node.js.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
USER node
EXPOSE 9101
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:9101/healthz || exit 1
CMD ["node", "src/main.mjs"]
