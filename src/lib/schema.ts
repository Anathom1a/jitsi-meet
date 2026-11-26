/**
 * Миграции схемы. Только добавлять новые элементы в конец массива,
 * уже применённые не менять.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX sessions_user_id_idx ON sessions (user_id);

  -- Одна подписка на пользователя. Нет строки — бесплатный тариф.
  CREATE TABLE subscriptions (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    plan_id TEXT NOT NULL,
    -- active: оплачено; past_due: автосписание не прошло, идёт льготный период
    status TEXT NOT NULL,
    current_period_end TIMESTAMPTZ NOT NULL,
    auto_renew BOOLEAN NOT NULL DEFAULT true,
    -- id сохранённого способа оплаты в ЮKassa для автосписаний
    payment_method_id TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE payments (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id TEXT NOT NULL,
    -- initial: первая оплата пользователем; renewal: автосписание
    kind TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL,
    -- pending | succeeded | canceled
    status TEXT NOT NULL,
    provider_payment_id TEXT UNIQUE,
    idempotence_key TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX payments_user_id_idx ON payments (user_id, created_at DESC);
  `,
  `
  -- Ссылки для восстановления пароля. В БД хранится только хеш токена.
  CREATE TABLE password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX password_reset_tokens_user_idx ON password_reset_tokens (user_id, created_at DESC);
  `,
  `
  -- Подтверждение email. NULL — не подтверждён.
  ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ;

  CREATE TABLE email_verification_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX email_verification_tokens_user_idx ON email_verification_tokens (user_id, created_at DESC);
  `,
  `
  -- Для каких периодов уже отправлены напоминание о списании и письмо об отключении
  -- (значение current_period_end на момент отправки), чтобы не слать повторно.
  ALTER TABLE subscriptions ADD COLUMN reminder_sent_for TIMESTAMPTZ;
  ALTER TABLE subscriptions ADD COLUMN ended_notified_for TIMESTAMPTZ;
  `,
  `
  -- Попытки входа для ограничения подбора пароля. Старше суток удаляются по cron.
  CREATE TABLE login_attempts (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL,
    ip TEXT,
    success BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX login_attempts_email_idx ON login_attempts (email, created_at DESC);
  CREATE INDEX login_attempts_ip_idx ON login_attempts (ip, created_at DESC) WHERE ip IS NOT NULL;
  `,
  `
  -- Запросы на смену email: ссылка подтверждения уходит на новый адрес.
  CREATE TABLE email_change_requests (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    new_email TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX email_change_requests_user_idx ON email_change_requests (user_id, created_at DESC);
  `,
  `
  -- Удалённый аккаунт: персональные данные стёрты, строка оставлена ради истории платежей.
  ALTER TABLE users ADD COLUMN deleted_at TIMESTAMPTZ;
  `,
  `
  -- Постоянные комнаты: личный адрес meet.chusoft.ru/<name>, одна на пользователя.
  CREATE TABLE personal_rooms (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL UNIQUE,
    -- зал ожидания: гости ждут, пока владелец их впустит
    lobby BOOLEAN NOT NULL DEFAULT true,
    -- пароль комнаты (PIN встречи), NULL — без пароля
    password TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  `,
  `
  -- Ключи API для встраивания на сайт. Секрет хранится только в виде SHA-256.
  CREATE TABLE api_keys (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    secret_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
  );
  CREATE INDEX api_keys_user_idx ON api_keys (user_id);

  -- Запросы к API для ограничения частоты; старше суток удаляются по cron.
  CREATE TABLE api_requests (
    key_id BIGINT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX api_requests_key_idx ON api_requests (key_id, created_at DESC);
  `,
  `
  -- Привязка Telegram: один чат на аккаунт, один аккаунт на чат.
  CREATE TABLE telegram_links (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    chat_id BIGINT NOT NULL UNIQUE,
    username TEXT,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Одноразовые ссылки t.me/<бот>?start=<token> для привязки (хранится хеш).
  CREATE TABLE telegram_link_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  `,
  `
  -- Статистика встреч: события присылает Prosody (mod_chusoft_events).
  -- Владелец — организатор с токеном (или владелец ключа API для встраивания).
  CREATE TABLE meetings (
    id BIGSERIAL PRIMARY KEY,
    meeting_key TEXT NOT NULL UNIQUE,
    room TEXT NOT NULL,
    owner_user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ,
    peak_participants INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX meetings_owner_idx ON meetings (owner_user_id, started_at DESC);

  CREATE TABLE meeting_participants (
    id BIGSERIAL PRIMARY KEY,
    meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    occupant_key TEXT NOT NULL,
    name TEXT,
    user_id BIGINT,
    joined_at TIMESTAMPTZ NOT NULL,
    left_at TIMESTAMPTZ,
    UNIQUE (meeting_id, occupant_key)
  );
  CREATE INDEX meeting_participants_user_idx ON meeting_participants (user_id);
  `,
  `
  -- Запланированные встречи: приглашения iCalendar, подписка на календарь, напоминания.
  CREATE TABLE scheduled_meetings (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uid TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    room TEXT NOT NULL,
    starts_at TIMESTAMPTZ NOT NULL,
    duration_min INTEGER NOT NULL,
    guests TEXT[] NOT NULL DEFAULT '{}',
    sequence INTEGER NOT NULL DEFAULT 0,
    canceled_at TIMESTAMPTZ,
    reminder_sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX scheduled_meetings_user_idx ON scheduled_meetings (user_id, starts_at);
  CREATE INDEX scheduled_meetings_reminder_idx ON scheduled_meetings (starts_at) WHERE reminder_sent_at IS NULL;

  -- Личная ссылка на ленту ICS (подписка в Яндекс Календаре и др.); хранится хеш токена.
  CREATE TABLE calendar_feeds (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  `,
  `
  -- Командные аккаунты: владелец с тарифом «Бизнес» приглашает сотрудников, они получают его тариф.
  CREATE TABLE teams (
    id BIGSERIAL PRIMARY KEY,
    owner_user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Один пользователь — в одной команде. Владелец тоже записан участником (role = owner).
  CREATE TABLE team_members (
    team_id BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (team_id, user_id)
  );

  CREATE TABLE team_invites (
    token_hash TEXT PRIMARY KEY,
    team_id BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX team_invites_team_idx ON team_invites (team_id);
  `,
  `
  -- Вебинары (тариф «Бизнес»): комната vebinar-<код>, ведущий — владелец, спикеры по email.
  CREATE TABLE webinars (
    id BIGSERIAL PRIMARY KEY,
    owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    room TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    starts_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX webinars_owner_idx ON webinars (owner_user_id, created_at);

  CREATE TABLE webinar_speakers (
    webinar_id BIGINT NOT NULL REFERENCES webinars(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    PRIMARY KEY (webinar_id, email)
  );
  `,
  `
  -- Брендинг компании (тариф «Бизнес»): логотип, фон и цвета комнат владельца и его команды.
  CREATE TABLE brandings (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    public_id TEXT NOT NULL UNIQUE,
    accent_color TEXT,
    background_color TEXT,
    logo_click_url TEXT,
    logo BYTEA,
    logo_type TEXT,
    background BYTEA,
    background_type TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Разовые комнаты, в которые входил организатор с брендингом: по ним Jitsi узнаёт брендинг.
  CREATE TABLE branded_rooms (
    room TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    used_at TIMESTAMPTZ NOT NULL
  );
  `,
  `
  -- Разовые комнаты, в которые входил организатор из кабинета: по ним находится владелец записи.
  CREATE TABLE organizer_rooms (
    room TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    used_at TIMESTAMPTZ NOT NULL
  );

  -- Записи встреч (сервер записи Jibri кладёт файлы в S3) и ИИ-конспекты по ним.
  -- user_id NULL — владелец комнаты не найден: запись удаляется по сроку, никому не показывается.
  CREATE TABLE recordings (
    id BIGSERIAL PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,
    user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
    room TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    audio_key TEXT,
    size_bytes BIGINT NOT NULL,
    duration_sec INTEGER,
    started_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    summary_status TEXT,
    summary_attempts INTEGER NOT NULL DEFAULT 0,
    summary_started_at TIMESTAMPTZ,
    summary_error TEXT,
    transcript TEXT,
    summary TEXT
  );
  CREATE INDEX recordings_user_idx ON recordings (user_id, created_at);
  CREATE INDEX recordings_expires_idx ON recordings (expires_at);
  CREATE INDEX recordings_summary_idx ON recordings (summary_status, created_at);
  `,
  `
  -- Фирменный виртуальный фон компании: в списке фонов во встречах компании и сам включается у сотрудников.
  ALTER TABLE brandings ADD COLUMN virtual_background BYTEA;
  ALTER TABLE brandings ADD COLUMN virtual_background_type TEXT;
  ALTER TABLE brandings ADD COLUMN virtual_background_default BOOLEAN NOT NULL DEFAULT TRUE;
  `,
  `
  -- Журнал действий администратора компании (владельца команды / тарифа «Бизнес»).
  CREATE TABLE audit_log (
    id BIGSERIAL PRIMARY KEY,
    org_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    details TEXT,
    ip TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX audit_log_org_idx ON audit_log (org_user_id, created_at);
  CREATE INDEX audit_log_created_idx ON audit_log (created_at);

  -- Домены компании: сотрудники с подтверждённой почтой на домене сами входят в команду.
  CREATE TABLE team_domains (
    domain TEXT PRIMARY KEY,
    team_id BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    verify_token TEXT NOT NULL,
    verified_at TIMESTAMPTZ,
    auto_join BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX team_domains_team_idx ON team_domains (team_id);
  `,
  `
  -- Онлайн-запись к специалисту: публичная страница /book/<slug> с рабочими часами (JSON по дням недели).
  CREATE TABLE booking_pages (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    duration_min INTEGER NOT NULL,
    buffer_min INTEGER NOT NULL DEFAULT 0,
    min_notice_min INTEGER NOT NULL DEFAULT 120,
    horizon_days INTEGER NOT NULL DEFAULT 30,
    hours JSONB NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Записи клиентов. Одновременно на одно время записаться нельзя (частичный уникальный индекс).
  CREATE TABLE bookings (
    public_id TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    starts_at TIMESTAMPTZ NOT NULL,
    duration_min INTEGER NOT NULL,
    client_name TEXT NOT NULL,
    client_email TEXT NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    room TEXT NOT NULL,
    meeting_id BIGINT REFERENCES scheduled_meetings(id) ON DELETE SET NULL,
    cancel_token_hash TEXT NOT NULL UNIQUE,
    canceled_at TIMESTAMPTZ,
    reminder_sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX bookings_slot_idx ON bookings (user_id, starts_at) WHERE canceled_at IS NULL;
  CREATE INDEX bookings_reminder_idx ON bookings (starts_at) WHERE reminder_sent_at IS NULL AND canceled_at IS NULL;
  `,
  `
  -- Регистрация на вебинары и платные билеты. Деньги идут в магазин ЮKassa организатора (ticket_shops),
  -- ключ магазина хранится зашифрованным (DATA_ENCRYPTION_KEY).
  ALTER TABLE webinars ADD COLUMN price_rub INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE webinars ADD COLUMN ticket_limit INTEGER;
  ALTER TABLE webinars ADD COLUMN registration_open BOOLEAN NOT NULL DEFAULT TRUE;

  CREATE TABLE ticket_shops (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    public_id TEXT NOT NULL UNIQUE,
    shop_id TEXT NOT NULL,
    secret_key_sealed TEXT NOT NULL,
    send_receipt BOOLEAN NOT NULL DEFAULT TRUE,
    vat_code INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- status: pending (ждёт оплаты), active (зарегистрирован / оплачен), canceled.
  CREATE TABLE webinar_tickets (
    id BIGSERIAL PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,
    webinar_id BIGINT NOT NULL REFERENCES webinars(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL,
    amount_rub INTEGER NOT NULL DEFAULT 0,
    payment_id TEXT UNIQUE,
    access_token_hash TEXT NOT NULL UNIQUE,
    join_count INTEGER NOT NULL DEFAULT 0,
    first_joined_at TIMESTAMPTZ,
    last_joined_at TIMESTAMPTZ,
    reminder_day_sent_at TIMESTAMPTZ,
    reminder_hour_sent_at TIMESTAMPTZ,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX webinar_tickets_email_idx ON webinar_tickets (webinar_id, email) WHERE status <> 'canceled';
  CREATE INDEX webinar_tickets_webinar_idx ON webinar_tickets (webinar_id, created_at);
  `,
  `
  -- Боты в MAX и VK: один чат на аккаунт и один аккаунт на чат в каждом мессенджере.
  CREATE TABLE messenger_links (
    platform TEXT NOT NULL,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_key TEXT NOT NULL,
    username TEXT,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (platform, user_id),
    UNIQUE (platform, chat_key)
  );

  CREATE TABLE messenger_link_tokens (
    token_hash TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  `,
  `
  -- Интеграции с CRM (Битрикс24, amoCRM): секрет (вебхук или токен) зашифрован DATA_ENCRYPTION_KEY.
  CREATE TABLE crm_connections (
    public_id TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    host TEXT NOT NULL,
    secret_sealed TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, kind)
  );

  -- Встречи, созданные из карточки CRM: туда же уходят запись и ИИ-конспект.
  CREATE TABLE crm_meetings (
    id BIGSERIAL PRIMARY KEY,
    room TEXT NOT NULL,
    connection_id TEXT NOT NULL REFERENCES crm_connections(public_id) ON DELETE CASCADE ON UPDATE CASCADE,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX crm_meetings_room_idx ON crm_meetings (room);
  `,
  `
  -- Настройки встреч организатора: сохранять чат, присылать итоги встречи.
  CREATE TABLE meeting_settings (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    save_chat BOOLEAN NOT NULL DEFAULT FALSE,
    meeting_summary BOOLEAN NOT NULL DEFAULT TRUE
  );

  -- История общего чата встречи (удаляется вместе со статистикой встречи).
  CREATE TABLE meeting_chat (
    id BIGSERIAL PRIMARY KEY,
    meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    ts TIMESTAMPTZ NOT NULL,
    name TEXT,
    text TEXT NOT NULL
  );
  CREATE INDEX meeting_chat_meeting_idx ON meeting_chat (meeting_id, ts);

  ALTER TABLE meetings ADD COLUMN summary_sent_at TIMESTAMPTZ;
  `,
  `
  -- Стуки гостей в зал ожидания (mod_chusoft_lobby): кнопка «Пустить» в мессенджере ведёт на /lobby/<токен>.
  CREATE TABLE lobby_knocks (
    token_hash TEXT PRIMARY KEY,
    room TEXT NOT NULL,
    knock_id TEXT NOT NULL,
    name TEXT NOT NULL,
    owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_at TIMESTAMPTZ,
    UNIQUE (room, knock_id)
  );
  `,
  `
  -- Кнопка «Позвонить нам» для сайта клиента и очередь звонков.
  CREATE TABLE call_widgets (
    owner_user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    public_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    allowed_origins TEXT[] NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE
  );

  CREATE TABLE call_requests (
    public_id TEXT PRIMARY KEY,
    owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    page_url TEXT NOT NULL DEFAULT '',
    room TEXT NOT NULL,
    status TEXT NOT NULL,
    visitor_token_hash TEXT NOT NULL UNIQUE,
    ip TEXT,
    operator_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    accepted_at TIMESTAMPTZ,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX call_requests_owner_idx ON call_requests (owner_user_id, status, created_at);
  `,
];
