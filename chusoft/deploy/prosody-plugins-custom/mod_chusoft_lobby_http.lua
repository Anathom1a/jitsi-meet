-- Чусофт встреча: впустить гостя из зала ожидания по запросу кабинета (кнопка «Пустить» в мессенджере).
--
--   POST /chusoft-lobby/approve
--   Authorization: Bearer <chusoft_events_secret>
--   { "room": "anna-room", "knock": "k1a2b3c4d5..." }
-- 200 — гость получил членство в комнате и войдёт сам; 404 — стука нет (гость ушёл или его уже впустили).
--
-- Стуки запоминает mod_chusoft_lobby на MUC-компоненте. Подключается к основному VirtualHost
-- (XMPP_MODULES=chusoft_lobby_http), адрес доступен на HTTP-порту Prosody (5280) только во внутренней сети:
--   curl -X POST -H "Host: meet.jitsi" -H "Authorization: Bearer …" http://xmpp.meet.jitsi:5280/chusoft-lobby/approve
-- Настройки: chusoft_events_secret, chusoft_lobby_muc (по умолчанию conference.<домен>).

local json = require "util.json";
local hashes = require "util.hashes";

local SECRET = module:get_option_string("chusoft_events_secret", "");
local MUC_HOST = module:get_option_string("chusoft_lobby_muc", "conference." .. module.host);

if SECRET == "" then
    module:log("warn", "chusoft_events_secret is not set, lobby approve endpoint is disabled");
    return;
end

local function constant_time_equals(a, b)
    if #a ~= #b then
        return false;
    end
    -- Сравниваем хеши: время не зависит от того, в каком символе расхождение.
    return hashes.sha256(a, true) == hashes.sha256(b, true);
end

local function reply(code, body)
    return { status_code = code; headers = { ["Content-Type"] = "application/json" }; body = json.encode(body) };
end

local function get_room(name)
    local host = prosody.hosts[MUC_HOST];
    local muc = host and host.modules and host.modules.muc;
    return muc and muc.get_room_from_jid(name .. "@" .. MUC_HOST) or nil;
end

local function approve(event)
    local request = event.request;
    local auth = request.headers.authorization or "";

    if not constant_time_equals(auth, "Bearer " .. SECRET) then
        return reply(401, { error = "unauthorized" });
    end
    local ok, data = pcall(json.decode, request.body or "");
    if not ok or type(data) ~= "table" or type(data.room) ~= "string" or type(data.knock) ~= "string"
        or not data.room:match("^[%w%-_%.]+$") or not data.knock:match("^k[%w]+$") then
        return reply(400, { error = "bad request" });
    end
    local room = get_room(data.room:lower());
    local knocks = room and room._data.chusoft_knocks;
    local knock = knocks and knocks[data.knock];

    if not knock then
        return reply(404, { error = "not found" });
    end
    knocks[data.knock] = nil;
    room:set_affiliation(true, knock.jid, "member");
    module:log("info", "Lobby guest %s admitted to %s from the cabinet", knock.name, room.jid);

    return reply(200, { ok = true; name = knock.name });
end

module:depends("http");
module:provides("http", {
    default_path = "/chusoft-lobby";
    route = { ["POST /approve"] = approve };
});
