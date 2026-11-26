# Развёртывание Чусофт встречи (docker-jitsi-meet)

Каталог содержит всё, что Чусофт добавляет поверх стандартного
[docker-jitsi-meet](https://github.com/jitsi/docker-jitsi-meet):

| Файл | Куда положить на сервере |
|---|---|
| `env.example` | дополнить им `.env` docker-jitsi-meet |
| `web/custom-config.js` | `${CONFIG}/web/custom-config.js` |
| `web/custom-interface_config.js` | `${CONFIG}/web/custom-interface_config.js` |
| `../branding/branding.json` | раздавать по `https://meet.chusoft.ru/static/chusoft-branding.json` (брендинг главной страницы) |
| `prosody-plugins-custom/mod_chusoft_plan_limits.lua` | `${CONFIG}/prosody/prosody-plugins-custom/` |
| `prosody-plugins-custom/mod_chusoft_events.lua` | `${CONFIG}/prosody/prosody-plugins-custom/` |
| `prosody-plugins-custom/mod_chusoft_webinar.lua` | `${CONFIG}/prosody/prosody-plugins-custom/` |
| `web/assetlinks.json` | раздавать по `https://meet.chusoft.ru/.well-known/assetlinks.json` (ссылки открываются в Android-приложении, `chusoft/docs/rustore.md`) |
| `../recorder/finalize.sh`, `../recorder/env.example` | сервер записи Jibri (раздел «Запись, трансляции, субтитры и ИИ-конспект») |
| `../autoscaler/` | отдельный контейнер рядом с docker-jitsi-meet (раздел «Автомасштабирование») |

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

## Режим вебинара (зрители)

Вебинар на тарифе «Бизнес» — комната `vebinar-<код>`, которую создаёт кабинет (`/account/webinars`).
В основную комнату (видеомост, лимит тарифа 200) входят только ведущий и спикеры с JWT кабинета:

```json
"context": { "user": { "id": "42", "moderator": "true" }, "chusoft_webinar": { "role": "host" } }
```

(`"role": "speaker"` — спикер, без прав модератора). Зрители открывают ссылку
`https://meet.chusoft.ru/vebinar-<код>#config.preferVisitor=true` без регистрации, и jicofo отправляет их на
отдельные узлы Prosody для зрителей («visitors» Jitsi). Зрители видят и слышат выступающих, пишут в чат,
поднимают руку; ведущий может пустить зрителя выступить. Счётчик зрителей виден в интерфейсе.

`mod_chusoft_webinar` объявляет флаг «зрители включены» только у комнат вебинара, ведёт списки ведущего и
спикеров для `mod_visitors_component` и сам не пускает в основную комнату остальных. Чтобы зрители были
только у вебинаров (а переполненная бесплатная встреча не становилась трансляцией для зрителей):

1. В `.env` — переменные из блока «Зрители» в `env.example` (`ENABLE_VISITORS=1`,
   `JICOFO_VISITORS_REQUIRE_MUC_CONFIG=1`, адреса узлов зрителей).
2. В `docker-compose.yml` добавить `JICOFO_VISITORS_REQUIRE_MUC_CONFIG` в список `environment` сервиса
   `jicofo`: шаблон `jicofo.conf` её читает, но в docker-compose.yml её нет (проверено по master
   docker-jitsi-meet, ноябрь 2026).
3. Компоненту зрителей Prosody задать `always_visitors_enabled = false` (через свой конфиг Prosody в
   `${CONFIG}/prosody/config/conf.d/`), иначе он ставит флаг всем комнатам.
4. Узлы зрителей — отдельные контейнеры Prosody с `PROSODY_VISITOR_INDEX=0,1,…` (готового
   compose-файла для них в docker-jitsi-meet сейчас нет). Один узел — до `VISITORS_MAX_VISITORS_PER_NODE`
   зрителей (по умолчанию 250). Каждый зритель получает видеопоток с JVB, поэтому для сотен зрителей
   нужен отдельный JVB или автомасштабирование.

Проверить на тестовом сервере: ведущий начинает вебинар из кабинета, зритель по ссылке попадает
в режим зрителя, обычная встреча при переполнении по-прежнему отказывает, а не переводит в зрители.

## Брендинг компаний

`web/custom-config.js` задаёт `config.brandingDataUrl = "https://my.chusoft.ru/api/branding"`: в комнате клиент
Jitsi запрашивает `?conferenceFqn=<комната>` и получает брендинг (логотип, фон, цвет кнопок) компании-владельца
комнаты на тарифе «Бизнес», а для остальных комнат — стандартный брендинг Чусофт встречи (то же, что в
`branding/branding.json`). На главной странице комнаты нет, там остаётся статичный файл.

Владельца комнаты кабинет определяет по постоянной комнате, вебинару, комнате встраивания (`c<id>-…`),
разовой комнате, в которую организатор входил из кабинета (30 дней), и запланированной встрече. Участники
команды получают брендинг владельца команды. Брендинг настраивается в кабинете: «Брендинг компании».

Ответ кабинета разрешён для `MEET_URL` (CORS) и кешируется на минуту. Если кабинет недоступен, встреча
открывается с оформлением Jitsi по умолчанию из `custom-interface_config.js`.

### Фирменный виртуальный фон

Компания загружает в «Брендинге» виртуальный фон камеры. Он попадает в Jitsi двумя путями:
- в ответе брендинга (`virtualBackgrounds`) — фон стоит первым в списке фонов во встречах компании у всех
  участников. В отличие от Jitsi, где фоны брендинга заменяют стандартные, у нас они добавляются к ним
  (`react/features/company-background`);
- в JWT владельца и участников команды (`context.chusoft_background.url`), если отмечено «включать автоматически»:
  модуль `company-background` включает фон до создания камеры в любой комнате. Если сотрудник выбрал другой фон
  или выключил его, выбор сохраняется в браузере и фон больше сам не включается.

Картинка отдаётся с CORS для `MEET_URL`: Jitsi рисует фон на canvas.

## Автомасштабирование

Сервис `chusoft/autoscaler` добавляет видеомосты в Yandex Cloud при росте нагрузки и убирает их без
обрыва встреч. Как он работает и как его запустить, описано в `chusoft/autoscaler/README.md`. На основном
сервере нужно:

1. **Пустить мосты к Prosody.** В `docker-compose.yml` у сервиса `prosody` опубликовать 5222 только на
   внутреннем адресе: `ports: ["<внутренний IP>:5222:5222"]`. В группе безопасности разрешить 5222 только из
   подсети мостов.
2. **Открыть статистику основного моста.** Автоскейлеру нужен `http://jvb:8080/colibri/stats` (частный API
   JVB). Сервис автоскейлера подключается к сети docker-jitsi-meet. Если статистика не отвечает, включите
   REST API JVB (`COLIBRI_REST_ENABLED=true`; имя переменной сверьте с README вашей версии).
3. **WebSocket мостов.** Каждый облачный мост получает `JVB_WS_SERVER_ID=<свой внутренний IP>`. Nginx
   контейнера `web` должен проксировать `/colibri-ws/<id>/…` на `<id>:9090`. Если в `meet.conf` вашей версии
   адрес моста зашит как `jvb`, замените его на `$1` из location.
4. **Группа безопасности мостов** (`YC_SECURITY_GROUP_IDS`): входящий UDP 10000 — из интернета;
   8080 и 9090 — только из подсети основного сервера; исходящие — без ограничений.
5. **Образ.** Ubuntu LTS: Docker ставится при первой загрузке, мост готов примерно через 2–3 минуты.
   Чтобы ускорить запуск, можно подготовить свой образ с Docker и `jitsi/jvb` и указать его в `YC_IMAGE_ID`.

Пароль `JVB_AUTH_PASSWORD` попадает в метаданные машин мостов, поэтому доступ к каталогу должен быть
только у администраторов.

Проверить на тестовом каталоге:
- запустить с `DRY_RUN=1`;
- с `MIN_BRIDGES=1` убедиться, что машина создаётся, мост появляется в логах Jicofo и встреча идёт через него;
- вернуть `MIN_BRIDGES=0` и дождаться, пока мост разгрузится и удалится.

## Сквозное шифрование на тарифе «Бизнес»

Кабинет кладёт в JWT организатора на «Бизнесе» `context.features.e2ee = "true"`. Модуль
`react/features/e2ee-default` (только веб) после входа организатора включает E2EE, остальные участники
подхватывают его сами, в том числе вошедшие позже. Настроек сервера не нужно: шифрование идёт в браузерах
(Insertable Streams), видеомост пересылает уже зашифрованные кадры.

Шифрование не включается автоматически:
- в вебинарах (`vebinar-*`) — узлы зрителей не поддерживают E2EE;
- во встречах от 20 участников — ограничение Jitsi (`MAX_MODE_LIMIT`), с 25 участников E2EE выключается;
- если в `config.e2ee` стоит `disabled` или `externallyManagedKey`.

Если подключился участник, приложение которого не умеет расшифровывать (старое мобильное приложение, неподходящий
браузер), автоматическое шифрование выключается и организатор видит уведомление. Организатор может выключить E2EE
сам в «Настройках безопасности».

Запись, трансляции и субтитры с E2EE не работают: Jibri и Jigasi не могут расшифровать поток. Когда эти функции
включат (`MEET_SERVER_FEATURES`), организатору перед записью нужно выключить шифрование.

## Доска, опросы и сессионные залы

Доступны на всех тарифах, отдельные серверы не нужны (доске — лёгкий контейнер).

| Функция | Как включается | Кто пользуется |
|---|---|---|
| Опросы | `DISABLE_POLLS=0` (компонент Prosody `polls`) | создают все участники, кроме зрителей вебинара |
| Сессионные залы | `ENABLE_BREAKOUT_ROOMS=1` (модуль `muc_breakout_rooms`) | залы создаёт модератор (организатор с JWT) |
| Доска (Excalidraw) | `WHITEBOARD_COLLAB_SERVER_URL_BASE=http://whiteboard.meet.jitsi` и сервис `whiteboard.yml` | открывает модератор, рисуют все; не больше 25 человек на доске |

Доска запускается дополнительным compose-файлом docker-jitsi-meet:

```bash
docker compose -f docker-compose.yml -f whiteboard.yml up -d
```

Nginx веб-контейнера сам проксирует `/socket.io/` на `whiteboard.meet.jitsi`, поэтому доска работает через
meet.chusoft.ru. `WHITEBOARD_COLLAB_SERVER_PUBLIC_URL` не задавайте: он нужен, только если сервер доски стоит
на отдельном домене. Ограничение 25 человек и ссылку на справку задаёт `web/custom-config.js`.

Проверка после развёртывания: встреча с тремя участниками, у модератора в меню «Ещё» есть «Показать интерактивную
доску», в чате вкладка «Опросы», в списке участников кнопка «Добавить сессионный зал». Все надписи — на русском.

## Запись, трансляции, субтитры и ИИ-конспект

Эти функции сильно нагружают серверы, поэтому **по умолчанию выключены** в двух местах:

- на сервере Jitsi: `ENABLE_RECORDING=0`, `ENABLE_LIVESTREAMING=0`, `ENABLE_TRANSCRIPTIONS=0` в `.env`;
- в кабинете: `MEET_SERVER_FEATURES` пуст. Тогда функций нет в JWT (кнопки скрыты и при включённом сервере),
  нет в описании тарифов, а кабинет не принимает записи.

Включать по одной, когда поднят сервер для неё. Кому из тарифов что доступно: запись и субтитры — «Про» и
«Бизнес», трансляции и ИИ-конспект — «Бизнес» (`src/lib/plans.ts` в chusoft-billing).

| Функция | Сервер | Jitsi `.env` | `MEET_SERVER_FEATURES` |
|---|---|---|---|
| Запись | Jibri: 4 vCPU и 8 ГБ на одну запись одновременно, S3 в РФ | `ENABLE_RECORDING=1` | `recording` |
| Трансляции в VK Видео и RuTube | тот же Jibri (одна запись или трансляция на экземпляр) | `ENABLE_RECORDING=1`, `ENABLE_LIVESTREAMING=1` | `livestreaming` |
| Живые субтитры | Jigasi-транскрибер + Vosk с русской моделью, 4 vCPU и 8 ГБ | `ENABLE_TRANSCRIPTIONS=1` | `transcription` |
| ИИ-конспект | распознавание (Whisper на GPU) и языковая модель, обе с API, совместимым с OpenAI | — | `recording,summary` |

**Запись.**

1. Отдельная машина с docker-jitsi-meet `jibri.yml` (модуль ядра `snd-aloop`, `shm_size: 2gb`), подключённая к
   Prosody основного сервера. Каждый экземпляр Jibri записывает одну встречу, для параллельных записей нужно
   несколько экземпляров.
2. Закрытый бакет в Yandex Object Storage или Selectel и сервисный аккаунт с правом записи в него. Те же
   `S3_*` нужны кабинету, чтобы выдавать ссылки на скачивание и удалять записи по сроку.
3. `chusoft/recorder/finalize.sh` смонтировать в контейнер jibri, переменные из `chusoft/recorder/env.example`
   добавить в `.env` и в `environment:` сервиса `jibri` в `jibri.yml`. Скрипт выделяет звуковую дорожку для
   конспекта, загружает файлы в S3 (curl с подписью SigV4), сообщает кабинету `POST /api/meet/recordings` и
   удаляет локальные файлы. Если что-то не получилось, файлы остаются в `JIBRI_RECORDING_DIR`, а скрипт можно
   запустить вручную: `finalize.sh <каталог записи>`.
4. В кабинете: `RECORDINGS_SECRET`, `S3_*`, cron `POST /api/cron/recordings` раз в 5 минут, затем
   `MEET_SERVER_FEATURES=recording`. Адрес `/api/meet/recordings` в nginx кабинета открыть только для сервера
   записи.
5. Запись получает владелец комнаты: постоянная комната, вебинар, встраивание, разовая комната из кабинета или
   запланированная встреча. Хранится 30 дней на «Про» и 90 на «Бизнесе». Если владельца найти не удалось,
   запись никому не показывается и удаляется через 7 дней. Перед записью участники видят запрос согласия
   (`config.recordings.requireConsent` в `web/custom-config.js`).

**Трансляции.** В окне встречи организатор вставляет адрес сервера и ключ из настроек эфира VK Видео или RuTube
одной строкой: `rtmp://сервер/приложение/ключ`. Jibri передаёт адрес, который не относится к YouTube, как есть.
Проверку адреса и русские подсказки задают `web/custom-config.js` и `lang/main-ru.json`. Вход через Google для
YouTube не настроен.

**Живые субтитры.** Сервисы `jigasi` в режиме транскрибера (`transcriber.yml` docker-jitsi-meet) и Vosk:

```yaml
  vosk:
    image: alphacep/kaldi-ru:latest
    restart: unless-stopped
    networks: [meet.jitsi]
```

В `.env` уже прописаны `JIGASI_TRANSCRIBER_CUSTOM_SERVICE` (Vosk), `JIGASI_TRANSCRIBER_VOSK_URL` и русский язык
по умолчанию. Расшифровки субтитров не сохраняются (`JIGASI_TRANSCRIBER_ENABLE_SAVING=0`). Имена переменных
сверены с master docker-jitsi-meet (ноябрь 2026). Как образ Jigasi выбирает движок, нужно проверить на
staging: в логах транскрибера должен быть `VoskTranscriptionService`.

**ИИ-конспект.** Строит кабинет по звуковой дорожке записи: распознаёт её через `TRANSCRIBE_API_URL`
(faster-whisper или speaches на своём сервере с GPU), а конспект пишет модель из `SUMMARY_API_URL` (например,
YandexGPT через совместимый с OpenAI API). Выбирайте сервисы с серверами в РФ: расшифровка содержит
персональные данные участников. Конспект с разделами «Кратко», «Обсудили», «Решения» и «Задачи» приходит
организатору письмом и виден в кабинете, в разделе «Записи встреч».

## Проверка модулей Prosody

Автономные тесты с заглушками Prosody (нужен Lua 5.4):

```
lua chusoft/deploy/prosody-plugins-custom/test_chusoft_plan_limits.lua
lua chusoft/deploy/prosody-plugins-custom/test_chusoft_events.lua
lua chusoft/deploy/prosody-plugins-custom/test_chusoft_webinar.lua
```

Тест проверяет логику модуля, но не настоящий Prosody: после развёртывания нужно
проверить лимиты на тестовом сервере (`staging.meet.chusoft.ru`).
