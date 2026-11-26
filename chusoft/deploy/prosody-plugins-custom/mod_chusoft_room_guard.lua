-- Чусофт встреча: «Закрыть вход» и «Исключить без возврата».
--
-- Ведущий (модератор) управляет двумя ключами метаданных комнаты (mod_room_metadata_component пишет их только
-- от модераторов):
--   chusoftLocked = true            — вход закрыт: новых участников не пускаем. Тех, кто уже был во встрече
--                                    (переподключение), пускаем; модераторов по JWT — тоже.
--   chusoftBans   = { "<endpoint>" } — исключить без возврата: модуль сам удаляет участника из встречи и
--                                    запоминает его — аккаунт кабинета (context.user.id), идентификатор браузера
--                                    (<stats-id> в presence) и, если включено, IP. Повторный вход — отказ.
-- Баны и закрытие живут, пока существует комната (до ухода последнего участника).
--
-- Подключается к MUC-компоненту: XMPP_MUC_MODULES=...,chusoft_room_guard
-- Настройки:
--   chusoft_ban_by_ip = false — банить и по IP. Включайте, только если Prosody видит настоящие IP посетителей
--                               (trusted_proxies для nginx), иначе за одним IP прокси окажутся все.

local jid = require "util.jid";
local st = require "util.stanza";

local BAN_BY_IP = module:get_option_boolean("chusoft_ban_by_ip", false);
local LOCKED_TEXT = "Ведущий закрыл вход в эту встречу";
local BANNED_TEXT = "Ведущий исключил вас из этой встречи";

local function is_service(nick, real_jid)
    if nick and nick:sub(-#"/focus") == "/focus" then
        return true;
    end
    local _, domain = jid.split(real_jid);
    return domain ~= nil and (domain:match("^auth%.") ~= nil or domain:match("^recorder%.") ~= nil
        or domain:match("^hidden%.") ~= nil);
end

-- Признаки, по которым узнаём человека: аккаунт из JWT, идентификатор браузера, IP (по настройке).
local function identities(origin, presence)
    local ids = {};
    local user = origin and origin.jitsi_meet_context_user;
    if user and user.id then
        table.insert(ids, "user:" .. tostring(user.id));
    end
    local stats_id = presence and presence:get_child_text("stats-id");
    if stats_id and stats_id ~= "" then
        table.insert(ids, "stats:" .. stats_id);
    end
    if BAN_BY_IP and origin and origin.ip then
        table.insert(ids, "ip:" .. origin.ip);
    end
    return ids;
end

local function session_of(real_jid)
    return prosody and prosody.full_sessions and prosody.full_sessions[real_jid] or nil;
end

local function is_token_moderator(origin)
    local user = origin and origin.jitsi_meet_context_user;
    return user ~= nil and (user.moderator == true or user.moderator == "true");
end

local function matches(set, ids)
    if not set then
        return false;
    end
    for _, id in ipairs(ids) do
        if set[id] then
            return true;
        end
    end
    return false;
end

local function deny(event, text)
    event.origin.send(st.error_reply(event.stanza, "cancel", "not-allowed", text));
    return true;
end

-- Раньше зала ожидания и остальных проверок входа.
module:hook("muc-occupant-pre-join", function (event)
    local room, origin, stanza, occupant = event.room, event.origin, event.stanza, event.occupant;
    if is_service(occupant and occupant.nick, stanza.attr.from) then
        return;
    end
    local ids = identities(origin, stanza);

    if matches(room._data.chusoft_bans, ids) and not is_token_moderator(origin) then
        module:log("info", "Banned participant denied in %s", room.jid);
        return deny(event, BANNED_TEXT);
    end
    local metadata = room.jitsiMetadata;
    if metadata and metadata.chusoftLocked == true and not is_token_moderator(origin)
        and not matches(room._data.chusoft_seen, ids) then
        module:log("info", "Locked room %s: join denied", room.jid);
        return deny(event, LOCKED_TEXT);
    end
end, 10);

-- Запоминаем всех, кто был во встрече: им можно переподключиться, когда вход закрыт.
module:hook("muc-occupant-joined", function (event)
    local room, occupant, origin = event.room, event.occupant, event.origin;
    if is_service(occupant.nick, occupant.bare_jid) then
        return;
    end
    room._data.chusoft_seen = room._data.chusoft_seen or {};
    for _, id in ipairs(identities(origin, occupant.get_presence and occupant:get_presence())) do
        room._data.chusoft_seen[id] = true;
    end
end);

local function ban_occupant(room, endpoint)
    if type(endpoint) ~= "string" or endpoint == "" or endpoint == "focus" then
        return;
    end
    local nick = room.jid .. "/" .. endpoint;
    local occupant = room:get_occupant_by_nick(nick);
    if not occupant then
        return;
    end
    room._data.chusoft_bans = room._data.chusoft_bans or {};
    for real_jid in occupant:each_session() do
        local session = session_of(real_jid);
        for _, id in ipairs(identities(session, occupant:get_presence(real_jid))) do
            room._data.chusoft_bans[id] = true;
            if room._data.chusoft_seen then
                room._data.chusoft_seen[id] = nil;
            end
        end
    end
    module:log("info", "Participant %s banned from %s", endpoint, room.jid);
    room:set_role(true, nick, "none", BANNED_TEXT);
end

module:hook("jitsi-metadata-updated", function (event)
    local room = event.room;
    if event.key ~= "chusoftBans" or not room or not room.jitsiMetadata then
        return;
    end
    local bans = room.jitsiMetadata.chusoftBans;
    if type(bans) ~= "table" then
        return;
    end
    room._data.chusoft_banned_endpoints = room._data.chusoft_banned_endpoints or {};
    for _, endpoint in ipairs(bans) do
        if not room._data.chusoft_banned_endpoints[endpoint] then
            room._data.chusoft_banned_endpoints[endpoint] = true;
            ban_occupant(room, endpoint);
        end
    end
end);
