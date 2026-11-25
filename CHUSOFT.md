# Чусофт встреча

Сервис видеовстреч **Чусофт встреча** — https://meet.chusoft.ru

## Основа и лицензия

Проект основан на открытом исходном коде [Jitsi Meet](https://github.com/jitsi/jitsi-meet)
и распространяется на условиях лицензии Apache License 2.0 (см. файл [LICENSE](LICENSE)).

Jitsi и Jitsi Meet являются товарными знаками 8x8, Inc. «Чусофт встреча» не связана
с 8x8 и проектом Jitsi и не одобрена ими. Бренд Jitsi в интерфейсе заменён на бренд Чусофт.

## Как устроен форк

- `upstream` — оригинальный репозиторий https://github.com/jitsi/jitsi-meet
- `chusoft` — ветка с изменениями Чусофт, регулярно переносится на свежий stable-релиз
  (`stable/jitsi-meet_XXXX`).

Правило: менять ядро как можно меньше. Бренд задаётся конфигами, переводами и ассетами,
подписки и биллинг — отдельным сервисом, который выдаёт JWT.

История изменений Чусофт — в истории коммитов ветки `chusoft`:

```
git log --oneline master..chusoft
```

## Что изменено относительно Jitsi Meet

| Область | Файлы |
|---|---|
| Название, домен, язык, приватность | `config.js`, `interface_config.js` |
| Переводы | `lang/main-ru.json`, `lang/main.json` |
| Заголовок, мета-теги, PWA | `title.html`, `manifest.json`, `static/secondScreen.html` |
| Логотип и иконки (временные) | `images/favicon.svg`, `images/watermark.svg`, `images/*.png`, `static/pwa/icons/*` |
| Заголовок окна второго экрана | `react/features/multi-screen/functions.web.ts` |
| Качество по тарифу: 1080p камера и экран до 30 кадров/с, если в JWT `features.hd = "true"` | `react/features/premium-quality/` (новый модуль), подключение в `react/features/app/middlewares.any.ts` |
| Шумоподавление Pro: DeepFilterNet3 (нейросеть, WebAssembly) вместо RNNoise, если в JWT `features["noise-pro"] = "true"`; при ошибке или слабом устройстве — автоматически RNNoise | `react/features/stream-effects/noise-suppression/` (`DeepFilterWorklet.ts`, `NoiseSuppressionEffect.ts`, `deepfilter/`), `resources/deepfilter/`, `webpack.config.js`, `Makefile`, сборка — `chusoft/scripts/build-deepfilter.ps1` |
| Постоянные комнаты: зал ожидания и пароль из JWT владельца (`context.chusoft_room`) включаются, когда владелец входит | `chusoft/deploy/prosody-plugins-custom/mod_chusoft_plan_limits.lua` |
| Статистика встреч: события входа, выхода и завершения уходят в кабинет | `chusoft/deploy/prosody-plugins-custom/mod_chusoft_events.lua` |
| Качество нельзя поднять через адрес ссылки (`#config.resolution=…`) | `react/features/base/config/configWhitelist.ts` |

## Каталог `chusoft/`

Всё, что Чусофт добавляет рядом с Jitsi, не меняя ядро:

- `chusoft/branding/branding.json` — цвета, логотип и фон через `dynamicBrandingUrl`;
- `chusoft/deploy/` — шаблоны для docker-jitsi-meet, формат JWT и инструкция
  ([chusoft/deploy/README.md](chusoft/deploy/README.md));
- `chusoft/deploy/prosody-plugins-custom/mod_chusoft_plan_limits.lua` — лимиты тарифа
  (участники, длительность) из JWT, с автономным тестом.

## Что ещё не сделано

- финальный логотип (сейчас временный значок «Ч» и цвет #1E5BD8);
- страница помощи `chusoft.ru/meet/help` (оферта и политика — общие документы на `chusoft.ru/dokumenty`);
- проверка модуля лимитов на настоящем Prosody.