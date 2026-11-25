# Чусофт встреча — кабинет и биллинг

Личный кабинет и подписки для [Чусофт встречи](https://meet.chusoft.ru) (форк Jitsi Meet,
репозиторий `chusoft-meet`). Кабинет регистрирует пользователей, принимает оплату через
ЮKassa, продлевает подписки и выдаёт организатору JWT, по которому Jitsi включает
возможности тарифа.

```
Пользователь → my.chusoft.ru (этот проект) ──JWT──→ meet.chusoft.ru (Jitsi + Prosody)
                     │  ↑ уведомления
                     ↓  │
                    ЮKassa
```

## Что умеет

- регистрация и вход по email и паролю, согласие на обработку ПД;
- тарифы «Бесплатный», «Про», «Бизнес» (`src/lib/plans.ts`, цены черновые);
- оплата через ЮKassa с сохранением карты и чеком по 54-ФЗ;
- автопродление за сутки до конца периода, льготный период 3 дня при отказе,
  отключение автопродления в кабинете;
- «Начать встречу»: JWT с `context.user`, `context.features` и `context.plan`
  и переход в Jitsi. Сюда же ведёт `TOKEN_AUTH_URL` из docker-jitsi-meet;
- история платежей.

## Разработка

Нужен Node.js 22+. PostgreSQL ставить не обязательно: без `DATABASE_URL` используется
встроенный PGlite (PostgreSQL в WebAssembly) в `./data/pglite`. Без ключей ЮKassa оплата
идёт через тестовую страницу `/dev/pay/<id>`.

```
cp .env.example .env.local   # задать JWT_APP_SECRET, остальное можно оставить пустым
npm install
npx next dev -H 127.0.0.1
```

Проверки:

```
npm test          # vitest: подписки, оплата, автопродление, JWT (PGlite в памяти)
npm run typecheck
npm run lint
```

## Продакшен

1. PostgreSQL 15+, переменная `DATABASE_URL`. Таблицы создаются при первом запуске
   (миграции в `src/lib/schema.ts`).
2. `npm ci && npm run build && npm start` за nginx на `https://my.chusoft.ru`.
3. ЮKassa: магазин с рекуррентными платежами и чеками, `YOOKASSA_SHOP_ID`,
   `YOOKASSA_SECRET_KEY`. В личном кабинете ЮKassa указать адрес уведомлений
   `https://my.chusoft.ru/api/yookassa/webhook` (события `payment.succeeded`,
   `payment.canceled`). Статус каждого платежа перепроверяется через API, но адрес
   стоит дополнительно ограничить IP-адресами ЮKassa в nginx.
4. Автопродление — cron раз в час:
   ```
   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://my.chusoft.ru/api/cron/renew
   ```
5. В `.env` docker-jitsi-meet: тот же `JWT_APP_SECRET` и
   `TOKEN_AUTH_URL=https://my.chusoft.ru/login?room={room}`.

## Устройство

| Файл | Что делает |
|---|---|
| `src/lib/billing.ts` | оформление оплаты, обработка статуса платежа, автопродление |
| `src/lib/subscription.ts` | правила: какой тариф действует сейчас, расчёт периода |
| `src/lib/yookassa.ts` | клиент API ЮKassa и тестовая заглушка |
| `src/lib/meet.ts` | имя комнаты и JWT для Jitsi |
| `src/lib/users.ts` | пользователи, пароли (bcrypt), сессии (в БД — только хеш токена) |
| `src/lib/db.ts`, `schema.ts` | PostgreSQL / PGlite и миграции |
| `src/app/actions.ts` | Server Actions: вход, регистрация, оплата, встреча |
| `src/app/api/yookassa/webhook` | уведомления ЮKassa |
| `src/app/api/cron/renew` | запуск автопродления |
| `src/app/meet/[room]` | выдача JWT и переход на встречу |

## Не сделано

- восстановление пароля и подтверждение email (нужна отправка писем);
- ограничение частоты попыток входа;
- письма об оплате и неудачном списании;
- пропорциональный перерасчёт при смене тарифа (сейчас новый период начинается с даты оплаты);
- проверка на тестовом магазине ЮKassa — пока только заглушка.
