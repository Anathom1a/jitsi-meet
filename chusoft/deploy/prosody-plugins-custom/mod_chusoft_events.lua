-- Чусофт встреча: события встреч для статистики в кабинете (chusoft-billing).
--
-- Отправляет POST <chusoft_events_url> с заголовком Authorization: Bearer <chusoft_events_secret>:
--   { "type": "joined", "meeting": "<uuid>", "room": "planerka", "ts": 1764064800,
--     "occupant": { "id": "abcd1234", "name": "Анна", "user_id": "42" } }
--   { "type": "left",   "meeting": ..., "room": ..., "ts": ..., "occupant": { "id": "abcd1234" } }
--   { "type": "ended",  "meeting": ..., "room": ..., "ts": ...,
--     "chat": [ { "ts": 1764064900, "name": "Анна", "text": "Привет" }, ... ] }
-- user_id — context.user.id из JWT (организатор), у гостей без токена его нет.
--
-- История чата: если в комнату вошёл организатор с признаком "chat-history": "true" в JWT
-- (context.features, включается в кабинете), модуль один раз сообщает в чат, что история сохраняется,
-- и собирает общие сообщения (не личные) — до CHAT_LIMIT сообщений по CHAT_TEXT_LIMIT символов.
-- Сообщения уходят в кабинет вместе с событием ended.
-- Служебные участники (focus, запись, транскрипция) не учитываются.
--
-- Подключается к MUC-компоненту: XMPP_MUC_MODULES=...,chusoft_events
-- Настройки компонента:
--   chusoft_events_url = "https://my.chusoft.ru/api/meet/events"
--   chusoft_events_secret = "<MEET_EVENTS_SECRET кабинета>"
--   chusoft_ignored_domains = { "auth.meet.chusoft.ru", "recorder.meet.chusoft.ru" }

local http = require "net.http";
local json = require "util.json";
local jid = require "util.jid";
local st = require "util.stanza";
local uuid = require "util.uuid";

local CHAT_LIMIT = 2000;
local CHAT_TEXT_LIMIT = 2000;
local CHAT_NOTICE = "Организатор сохраняет историю общего чата этой встречи. Личные сообщения не сохраняются.";

local EVENTS_URL = module:get_option_string("chusoft_events_url", "");
local EVENTS_SECRET = module:get_option_string("chusoft_events_secret", "");
local muc_domain_base = module:get_option_string("muc_mapper_domain_base",
    (module.host:gsub("^conference%.", "")));
local ignored_domains = module:get_option_set("chusoft_ignored_domains", {
    "auth."..muc_domain_base;
    "recorder."..muc_domain_base;
    "hidden."..muc_domain_base;
});

if EVENTS_URL == "" or EVENTS_SECRET == "" then
    module:log("warn", "chusoft_events_url / chusoft_events_secret are not set, meeting statistics are disabled");
    return;
end

local function is_healthcheck_room(room_jid)
    return room_jid:sub(1, #"__jicofo-health-check") == "__jicofo-health-check";
end

local function is_service_occupant(occupant_nick, real_jid)
    if occupant_nick and occupant_nick:sub(-#"/focus") == "/focus" then
        return true;
    end
    local _, domain = jid.split(real_jid);
    return domain ~= nil and ignored_domains:contains(domain);
end

local function send(payload)
    local body = json.encode(payload);

    http.request(EVENTS_URL, {
        method = "POST";
        headers = {
            ["Content-Type"] = "application/json";
            ["Authorization"] = "Bearer "..EVENTS_SECRET;
        };
        body = body;
    }, function (response_body, code)
        if code ~= 200 and code ~= 202 then
            module:log("warn", "Meeting event %s for %s failed: %s %s", payload.type, payload.room,
                tostring(code), tostring(response_body));
        end
    end);
end

local function occupant_name(occupant)
    local presence = occupant.get_presence and occupant:get_presence();

    return presence and presence:get_child_text("nick", "http://jabber.org/protocol/nick") or nil;
end

local function base_event(room, event_type)
    return {
        type = event_type;
        meeting = room._data.chusoft_meeting_id;
        room = jid.node(room.jid);
        ts = os.time();
    };
end

local function feature_enabled(origin, name)
    local features = origin and origin.jitsi_meet_context_features;
    local value = features and features[name];
    return value == true or value == "true";
end

local function start_chat_history(room)
    if room._data.chusoft_chat then
        return;
    end
    room._data.chusoft_chat = {};
    -- Сообщение от имени комнаты: видят все участники, включая тех, кто вошёл раньше организатора.
    room:broadcast_message(st.message({ type = "groupchat", from = room.jid })
        :tag("body"):text(CHAT_NOTICE):up());
end

module:hook("muc-occupant-joined", function (event)
    local room, occupant, origin = event.room, event.occupant, event.origin;

    if is_healthcheck_room(room.jid) or is_service_occupant(occupant.nick, occupant.bare_jid) then
        return;
    end
    if not room._data.chusoft_meeting_id then
        room._data.chusoft_meeting_id = uuid.generate();
    end
    if feature_enabled(origin, "chat-history") then
        start_chat_history(room);
    end
    local user = origin and origin.jitsi_meet_context_user;
    local payload = base_event(room, "joined");

    payload.occupant = {
        id = select(3, jid.split(occupant.nick));
        name = occupant_name(occupant);
        user_id = user and user.id and tostring(user.id) or nil;
    };
    send(payload);
end);

module:hook("muc-occupant-left", function (event)
    local room, occupant = event.room, event.occupant;

    if not room._data.chusoft_meeting_id or is_service_occupant(occupant.nick, occupant.bare_jid) then
        return;
    end
    local payload = base_event(room, "left");

    payload.occupant = { id = select(3, jid.split(occupant.nick)) };
    send(payload);
end);

-- Общие сообщения чата (type=groupchat с текстом). Служебные сообщения Jitsi без body (реакции, субтитры,
-- json-message) и личные сообщения сюда не попадают.
module:hook("muc-occupant-groupchat", function (event)
    local room, occupant, stanza = event.room, event.occupant, event.stanza;
    local chat = room._data.chusoft_chat;

    if not chat or not occupant or #chat >= CHAT_LIMIT or is_service_occupant(occupant.nick, occupant.bare_jid) then
        return;
    end
    local text = stanza:get_child_text("body");

    if not text or text == "" then
        return;
    end
    table.insert(chat, {
        ts = os.time();
        name = occupant_name(occupant);
        text = text:sub(1, CHAT_TEXT_LIMIT);
    });
end, 40);

module:hook("muc-room-destroyed", function (event)
    local room = event.room;

    if room._data.chusoft_meeting_id and not room._data.chusoft_meeting_ended then
        room._data.chusoft_meeting_ended = true;
        local payload = base_event(room, "ended");
        local chat = room._data.chusoft_chat;

        if chat and #chat > 0 then
            payload.chat = chat;
        end
        send(payload);
    end
end);
