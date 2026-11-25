-- Чусофт встреча: события встреч для статистики в кабинете (chusoft-billing).
--
-- Отправляет POST <chusoft_events_url> с заголовком Authorization: Bearer <chusoft_events_secret>:
--   { "type": "joined", "meeting": "<uuid>", "room": "planerka", "ts": 1764064800,
--     "occupant": { "id": "abcd1234", "name": "Анна", "user_id": "42" } }
--   { "type": "left",   "meeting": ..., "room": ..., "ts": ..., "occupant": { "id": "abcd1234" } }
--   { "type": "ended",  "meeting": ..., "room": ..., "ts": ... }
-- user_id — context.user.id из JWT (организатор), у гостей без токена его нет.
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
local uuid = require "util.uuid";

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

module:hook("muc-occupant-joined", function (event)
    local room, occupant, origin = event.room, event.occupant, event.origin;

    if is_healthcheck_room(room.jid) or is_service_occupant(occupant.nick, occupant.bare_jid) then
        return;
    end
    if not room._data.chusoft_meeting_id then
        room._data.chusoft_meeting_id = uuid.generate();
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

module:hook("muc-room-destroyed", function (event)
    local room = event.room;

    if room._data.chusoft_meeting_id and not room._data.chusoft_meeting_ended then
        room._data.chusoft_meeting_ended = true;
        send(base_event(room, "ended"));
    end
end);
