-- Чусофт встреча: лимиты тарифа для комнат (участники и длительность).
--
-- Лимиты приходят из JWT организатора, который выпускает биллинг Чусофт:
--
--   "context": {
--       "user": { ... },
--       "features": { "recording": true, ... },
--       "plan": { "name": "pro", "max_participants": 100, "max_duration_min": 0 }
--   }
--
-- 0 или отсутствие значения означает «без ограничения».
--
-- Постоянная комната (context.chusoft_room = { lobby = true, password = "1234" }) — токен владельца:
-- когда владелец входит в свою комнату, модуль включает зал ожидания и пароль.
-- Комната получает лучший тариф среди вошедших в неё владельцев токенов:
-- если платный организатор зайдёт позже гостей, лимиты комнаты повысятся.
-- Пока в комнате нет ни одного владельца токена, действуют лимиты по умолчанию
-- (chusoft_default_max_participants / chusoft_default_max_duration_min).
--
-- Подключается к MUC-компоненту (conference.<domain>):
--   docker-jitsi-meet: XMPP_MUC_MODULES=chusoft_plan_limits и файл в
--   ${CONFIG}/prosody/prosody-plugins-custom/
--
-- Настройки компонента (необязательные):
--   chusoft_default_max_participants = 0      -- лимит участников без токена
--   chusoft_default_max_duration_min = 0      -- лимит длительности без токена
--   chusoft_duration_warning_min = 5          -- за сколько минут предупредить
--   chusoft_ignored_domains = { "auth.meet.chusoft.ru", "recorder.meet.chusoft.ru" }
--
-- Модуль не зависит от util.lib.lua Jitsi, чтобы работать из каталога
-- prosody-plugins-custom.

local jid = require "util.jid";
local st = require "util.stanza";

local muc_domain_base = module:get_option_string("muc_mapper_domain_base",
    (module.host:gsub("^conference%.", "")));

local DEFAULT_MAX_PARTICIPANTS = module:get_option_number("chusoft_default_max_participants", 0);
local DEFAULT_MAX_DURATION_MIN = module:get_option_number("chusoft_default_max_duration_min", 0);
local WARNING_MIN = module:get_option_number("chusoft_duration_warning_min", 5);
local ignored_domains = module:get_option_set("chusoft_ignored_domains", {
    "auth."..muc_domain_base;
    "recorder."..muc_domain_base;
    "hidden."..muc_domain_base;
});

local WARNING_TEXT = "Встреча завершится через %d мин.: закончилось время, доступное по тарифу.";
local END_REASON = "Время встречи по тарифу истекло";

local function is_healthcheck_room(room_jid)
    return room_jid:sub(1, #"__jicofo-health-check") == "__jicofo-health-check";
end

-- Служебные участники (focus, запись, транскрипция) не считаются.
local function is_service_occupant(occupant_nick, real_jid)
    if occupant_nick and occupant_nick:sub(-#"/focus") == "/focus" then
        return true;
    end
    local _, domain = jid.split(real_jid);
    return domain ~= nil and ignored_domains:contains(domain);
end

local function to_limit(value)
    local n = tonumber(value);
    if n == nil or n <= 0 then
        return 0;
    end
    return math.floor(n);
end

-- Больше — лучше, но 0 («без лимита») лучше любого числа.
local function better_limit(a, b)
    if a == 0 or b == 0 then
        return 0;
    end
    return math.max(a, b);
end

-- Сохраняем тариф из токена в сессии, когда токен проверен.
module:hook_global("jitsi-authentication-token-verified", function (event)
    local claims, session = event.claims, event.session;
    local plan = claims and claims.context and claims.context.plan;

    if type(plan) == "table" then
        session.chusoft_plan = {
            name = tostring(plan.name or "");
            max_participants = to_limit(plan.max_participants);
            max_duration_min = to_limit(plan.max_duration_min);
        };
    end

    -- Постоянная комната владельца: настройки действуют только в комнате из claim room.
    local personal = claims and claims.context and claims.context.chusoft_room;

    if type(personal) == "table" and type(claims.room) == "string" then
        session.chusoft_room = {
            room = claims.room:lower();
            lobby = personal.lobby == true or personal.lobby == "true";
            password = type(personal.password) == "string" and personal.password ~= "" and personal.password or nil;
        };
    end
end);

-- Зал ожидания и пароль постоянной комнаты включаются, когда в неё входит владелец (один раз на комнату).
-- Гости, вошедшие раньше владельца, остаются во встрече.
local function apply_personal_room(room, settings)
    if room._data.chusoft_room_applied or jid.node(room.jid) ~= settings.room then
        return;
    end
    room._data.chusoft_room_applied = true;

    if settings.password and not room:get_password() then
        room:set_password(settings.password);
    end
    if settings.lobby and not room._data.lobbyroom then
        prosody.events.fire_event("create-lobby-room", { room = room });
    end
    module:log("info", "Personal room %s: lobby=%s password=%s", room.jid, tostring(settings.lobby),
        settings.password and "set" or "none");
end

local function get_room_limits(room)
    local limits = room._data.chusoft_limits;
    if limits == nil then
        limits = {
            plan = "default";
            max_participants = to_limit(DEFAULT_MAX_PARTICIPANTS);
            max_duration_min = to_limit(DEFAULT_MAX_DURATION_MIN);
            from_token = false;
        };
        room._data.chusoft_limits = limits;
    end
    return limits;
end

local function apply_plan(room, plan)
    local limits = get_room_limits(room);

    if not limits.from_token then
        -- Первый владелец токена задаёт лимиты вместо значений по умолчанию.
        limits.plan = plan.name;
        limits.max_participants = plan.max_participants;
        limits.max_duration_min = plan.max_duration_min;
        limits.from_token = true;
    else
        limits.max_participants = better_limit(limits.max_participants, plan.max_participants);
        limits.max_duration_min = better_limit(limits.max_duration_min, plan.max_duration_min);
        if plan.name ~= "" then
            limits.plan = plan.name;
        end
    end
    module:log("info", "Room %s limits: plan=%s participants=%s duration_min=%s",
        room.jid, limits.plan, limits.max_participants, limits.max_duration_min);
end

local function count_participants(room)
    local count = 0;
    for occupant_nick, occupant in room:each_occupant() do
        if not is_service_occupant(occupant_nick, occupant.bare_jid) then
            count = count + 1;
        end
    end
    return count;
end

local function send_room_message(room, text)
    local msg = st.message({ type = "groupchat", from = room.jid })
        :tag("body"):text(text):up();
    room:broadcast_message(msg);
end

-- Таймер длительности. При каждом срабатывании пересчитывает остаток,
-- поэтому повышение тарифа во время встречи учитывается автоматически.
local function start_duration_timer(room)
    if room._data.chusoft_timer_started then
        return;
    end
    room._data.chusoft_timer_started = true;

    local function tick()
        if room.destroying or room._data.chusoft_ended then
            return nil;
        end
        local limits = get_room_limits(room);
        if limits.max_duration_min == 0 then
            -- Лимита нет (сейчас); проверим снова позже: тариф мог смениться.
            return 60;
        end

        local ends_at = room._data.chusoft_started + limits.max_duration_min * 60;
        local remaining = ends_at - os.time();

        if remaining <= 0 then
            room._data.chusoft_ended = true;
            module:log("info", "Room %s reached duration limit (%s min)", room.jid, limits.max_duration_min);
            room:destroy(nil, END_REASON);
            return nil;
        end

        local warn_at = WARNING_MIN * 60;
        if remaining <= warn_at and not room._data.chusoft_warned then
            room._data.chusoft_warned = true;
            send_room_message(room, WARNING_TEXT:format(math.max(1, math.ceil(remaining / 60))));
        end

        return math.min(60, remaining);
    end

    module:add_timer(1, tick);
end

module:hook("muc-occupant-pre-join", function (event)
    local room, origin, stanza = event.room, event.origin, event.stanza;

    if is_healthcheck_room(room.jid) then
        return;
    end
    if is_service_occupant(nil, stanza.attr.from) then
        return;
    end

    if origin and origin.chusoft_plan then
        apply_plan(room, origin.chusoft_plan);
    end

    local limits = get_room_limits(room);

    if limits.max_participants > 0 and count_participants(room) >= limits.max_participants then
        module:log("info", "Room %s is full for plan %s (%s participants)",
            room.jid, limits.plan, limits.max_participants);
        origin.send(st.error_reply(stanza, "cancel", "service-unavailable"));
        return true;
    end
end, 5);

module:hook("muc-occupant-joined", function (event)
    local room, occupant = event.room, event.occupant;

    if is_healthcheck_room(room.jid) or is_service_occupant(occupant.nick, occupant.bare_jid) then
        return;
    end
    if room._data.chusoft_started == nil then
        room._data.chusoft_started = os.time();
    end
    start_duration_timer(room);

    if event.origin and event.origin.chusoft_room then
        apply_personal_room(room, event.origin.chusoft_room);
    end
end);

-- Комната закрыта (все вышли или её завершили): останавливаем таймер.
module:hook("muc-room-destroyed", function (event)
    event.room._data.chusoft_ended = true;
end);
