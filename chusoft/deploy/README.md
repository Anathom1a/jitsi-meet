# Развёртывание Чусофт встречи (docker-jitsi-meet)

Каталог содержит всё, что Чусофт добавляет поверх стандартного
[docker-jitsi-meet](https://github.com/jitsi/docker-jitsi-meet):

| Файл | Куда положить на сервере |
|---|---|
| `env.example` | дополнить им `.env` docker-jitsi-meet |
| `web/custom-config.js` | `${CONFIG}/web/custom-config.js` |
| `web/custom-interface_config.js` | `${CONFIG}/web/custom-interface_config.js` |
| `../branding/branding.json` | раздавать по `https://meet.chusoft.ru/static/chusoft-branding.json` |
| `prosody-plugins-custom/mod_chusoft_plan_limits.lua` | `${CONFIG}/prosody/prosody-plugins-custom/` |
| `prosody-plugins-custom/mod_chusoft_events.lua` | `${CONFIG}/prosody/prosody-plugins-custom/` |

`${CONFIG}` — каталог конфигурации docker-jitsi-meet (по умолчанию `~/.jitsi-meet-cfg`).

## Порядок

1. Сервер в РФ, Ubuntu LTS, Docker. Открыть TCP 80, 443 и UDP 10000.
2. DNS: `meet.chusoft.ru` → публичный IP сервера.
3. Скачать последний релиз docker-jitsi-meet, `cp env.example .env`, выполнить `./gen-passwords.sh`.
4. Дописать в `.env` значения из `env.example` этого каталога, задать `JVB_ADVERTISE_IPS`
   и сгенерировать `JWT_APP_SECRET` (секрет хранить только на сервере и в биллинге).
5. Скопировать файлы из таблицы выше.
6. Собрать веб-образ из ветки `chusoft` этого репозитория (`make compile`, затем образ `web`
   с собранным `libs/`, `css/`, `lang/`, `images/`, `static/`) и указать его в `docker-compose.yml`
   вместо `jitsi/web`.
7. `docker compose up -d`, проверить звонок вдвоём (P2P) и втроём (через JVB).

## JWT от биллинга

Биллинг подписывает токен секретом `JWT_APP_SECRET` (HS256):

```json
{
  "iss": "chusoft-meet",
  "aud": "chusoft-meet",
  "sub": "meet.chusoft.ru",
  "room": "*",
  "exp": 1767225600,
  "context": {
    "user": { "id": "u_123", "name": "Иван Петров", "email": "ivan@example.ru", "moderator": true },
    "features": { "recording": "true", "livestreaming": "false", "transcription": "false", "hd": "true", "noise-pro": "true" },
    "plan": { "name": "pro", "max_participants": 100, "max_duration_min": 0 },
    "chusoft_room": { "lobby": true, "password": "1234" }
  }
}
```

- `context.features.hd = "true"` включает видео 1080p и демонстрацию экрана до 30 кадров/с (модуль
  `react/features/premium-quality`); без него — стандартные 720p и 5 кадров/с.
- `context.features["noise-pro"] = "true"` — шумоподавление на нейросети DeepFilterNet3 вместо RNNoise; файлы
  модели раздаются из `libs/deepfilter/` (см. `resources/deepfilter/README.md`).
- `context.features` включает или скрывает кнопки записи и трансляций
  (в `custom-config.js` стоит `enableFeaturesBasedOnToken = true`).
- `context.plan` читает модуль `mod_chusoft_plan_limits`: лимит участников и длительности,
  `0` — без ограничения. Гости заходят без токена; комната получает лучший тариф среди
  вошедших владельцев токенов, иначе действуют `chusoft_default_*` из конфига Prosody.

`context.chusoft_room` есть только в токене владельца постоянной комнаты: когда он входит, модуль
`mod_chusoft_plan_limits` ставит пароль и включает зал ожидания (нужен `ENABLE_LOBBY=1`). Гости, вошедшие
раньше владельца, остаются во встрече. Чужую постоянную комнату кабинет открывает без токена.

Токены выдаёт кабинет из репозитория `chusoft-billing` (https://my.chusoft.ru): кнопка «Начать встречу»
ведёт на `https://meet.chusoft.ru/<комната>?jwt=<токен>`. Гость без токена, который пытается
начать встречу, попадает на вход в кабинет (`TOKEN_AUTH_URL`).

## Статистика встреч

`mod_chusoft_events` отправляет в кабинет события «вошёл / вышел / встреча закончилась»
(`POST https://my.chusoft.ru/api/meet/events`, секрет `MEET_EVENTS_SECRET`). Владелец встречи — организатор с
токеном; служебные участники не учитываются. Без `chusoft_events_url` и `chusoft_events_secret` модуль
ничего не отправляет. Адрес `/api/meet/events` стоит закрыть в nginx кабинета для всех, кроме сервера Jitsi.

## Встраивание на сайт (iframe)

Клиенты на тарифе «Бизнес» встраивают встречи через `https://meet.chusoft.ru/external_api.js` и JWT из
API кабинета (`POST /api/v1/meetings`, см. `/account/developers`). Для этого nginx веб-контейнера не
должен отдавать `X-Frame-Options: DENY` или `Content-Security-Policy: frame-ancestors 'self'` — проверить
после развёртывания. Комнаты встраивания имеют вид `c<id аккаунта>-<имя>`.

## Проверка модуля лимитов

Автономный тест с заглушками Prosody (нужен Lua 5.4):

```
lua chusoft/deploy/prosody-plugins-custom/test_chusoft_plan_limits.lua
lua chusoft/deploy/prosody-plugins-custom/test_chusoft_events.lua
```

Тест проверяет логику модуля, но не настоящий Prosody: после развёртывания нужно
проверить лимиты на тестовом сервере (`staging.meet.chusoft.ru`).
