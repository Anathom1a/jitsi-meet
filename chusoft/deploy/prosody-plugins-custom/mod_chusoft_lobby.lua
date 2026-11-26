-- Чусофт встреча: «Гость ждёт в зале ожидания» — уведомление организатору в мессенджер.
--
-- Когда гость стучится в комнату с залом ожидания (members-only + lobby Jitsi), модуль запоминает стук
-- под случайным id и отправляет в кабинет (тот же адрес и секрет, что у mod_chusoft_events):
--   { "type": "knock", "room": "anna-room", "ts": 1764064800, "knock": { "id": "k1a2b3c4d5", "name": "Иван" } }
-- Кабинет присылает владельцу комнаты сообщение в Telegram / MAX / VK с кнопкой «Пустить». Впускает гостя
-- mod_chusoft_lobby_http (на основном VirtualHost): он находит стук по id и выдаёт гостю членство в комнате —
-- так же, как кнопка «Впустить» у модератора, после чего клиент гостя сам входит во встречу.
-- Настоящий JID гостя кабинету не передаётся.
--
-- Подключается к MUC-компоненту рядом с chusoft_events: XMPP_MUC_MODULES=...,chusoft_lobby
-- Настройки: chusoft_events_url, chusoft_events_secret (общие с mod_chusoft_events).

local http = require "net.http";
local json = require "util.json";
local jid = require "util.jid";
local uuid = require "util.uuid";

local EVENTS_URL = module:get_option_string("chusoft_events_url", "");
local EVENTS_SECRET = module:get_option_string("chusoft_events_secret", "");
-- Повторный стук того же гостя (клиент переподключается) не шлём чаще, чем раз в столько секунд.
local REPEAT_SEC = 120;
-- Стук хранится не дольше, чем столько секунд.
local KNOCK_TTL_SEC = 30 * 60;
local MAX_KNOCKS = 50;

if EVENTS_URL == "" or EVENTS_SECRET == "" then
    module:log("warn", "chusoft_events_url / chusoft_events_secret are not set, lobby notifications are disabled");
    return;
end

local function send(payload)
    http.request(EVENTS_URL, {
        method = "POST";
        headers = { ["Content-Type"] = "application/json"; ["Authorization"] = "Bearer "..EVENTS_SECRET };
        body = json.encode(payload);
    }, function (response_body, code)
        if code ~= 200 and code ~= 202 then
            module:log("warn", "Lobby knock for %s failed: %s %s", payload.room, tostring(code), tostring(response_body));
        end
    end);
end

local function prune(knocks, now)
    local count = 0;
    for id, knock in pairs(knocks) do
        if now - knock.ts > KNOCK_TTL_SEC then
            knocks[id] = nil;
        else
            count = count + 1;
        end
    end
    return count;
end

-- Раньше шлюза зала ожидания (mod_muc_lobby_rooms, приоритет -4): видим гостя, которого сейчас отправят в зал.
module:hook("muc-occupant-pre-join", function (event)
    local room, occupant, stanza = event.room, event.occupant, event.stanza;

    if not room._data.lobbyroom or not room:get_members_only() then
        return;
    end
    if occupant and occupant.nick and occupant.nick:sub(-#"/focus") == "/focus" then
        return;
    end
    local real = stanza.attr.from;
    local affiliation = room:get_affiliation(real);
    if affiliation and affiliation ~= "none" then
        return;
    end
    local name = stanza:get_child_text("nick", "http://jabber.org/protocol/nick");
    if not name or name == "" then
        return; -- без имени Jitsi в зал не пускает
    end

    local now = os.time();
    local bare = jid.bare(real);
    room._data.chusoft_knocks = room._data.chusoft_knocks or {};
    local knocks = room._data.chusoft_knocks;
    local count = prune(knocks, now);

    for _, knock in pairs(knocks) do
        if knock.jid == bare and now - knock.ts < REPEAT_SEC then
            return;
        end
    end
    if count >= MAX_KNOCKS then
        return;
    end

    local id = "k" .. uuid.generate():gsub("-", ""):sub(1, 20);
    knocks[id] = { jid = bare; name = name; ts = now };
    send({ type = "knock"; room = jid.node(room.jid); ts = now; knock = { id = id; name = name:sub(1, 200) } });
end, -3);

-- Гость вошёл в комнату (его впустили) — стук больше не нужен.
module:hook("muc-occupant-joined", function (event)
    local knocks = event.room._data.chusoft_knocks;
    if not knocks then
        return;
    end
    local bare = event.occupant and event.occupant.bare_jid;
    for id, knock in pairs(knocks) do
        if knock.jid == bare then
            knocks[id] = nil;
        end
    end
end);
