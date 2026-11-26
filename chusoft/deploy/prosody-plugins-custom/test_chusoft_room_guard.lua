-- Автономный тест mod_chusoft_room_guard.lua с заглушками Prosody.
-- Запуск: lua test_chusoft_room_guard.lua (из этого каталога)

local dir = arg[0]:match("^(.*)[/\\]") or ".";

package.loaded["util.jid"] = {
    split = function (j)
        if not j then return nil; end
        local node, host = j:match("^([^@/]+)@([^/]+)");
        if node then return node, host; end
        return nil, j:match("^([^/]+)");
    end,
};
package.loaded["util.stanza"] = {
    error_reply = function (_, typ, cond, text) return { error = cond, text = text }; end
};

local hooks = {};
local options = {};
local function load()
    for k in pairs(hooks) do hooks[k] = nil; end
    _G.module = {
        get_option_boolean = function (_, name, d) if options[name] ~= nil then return options[name]; end return d; end,
        hook = function (_, name, fn) hooks[name] = fn; end,
        log = function () end,
    };
    dofile(dir .. "/mod_chusoft_room_guard.lua");
end
load();

local failures = 0;
local function check(cond, msg)
    if cond then print("ok   " .. msg) else failures = failures + 1; print("FAIL " .. msg) end
end

local function presence(stats)
    return { get_child_text = function (_, name) if name == "stats-id" then return stats; end end };
end

local sessions = {};
_G.prosody = { full_sessions = sessions };

local function new_room()
    local room = { jid = "planerka@conference.meet.jitsi", _data = {}, jitsiMetadata = {}, occupants = {}, roles = {} };
    function room:get_occupant_by_nick(nick) return self.occupants[nick]; end
    function room:set_role(_, nick, role, reason) self.roles[nick] = { role = role, reason = reason }; end
    return room;
end

-- Вход: pre-join, затем joined (как в Prosody)
local function join(room, endpoint, opts)
    opts = opts or {};
    local real = opts.real or (endpoint .. "@meet.jitsi/r");
    local origin = { jitsi_meet_context_user = opts.user, ip = opts.ip };
    local reply;
    origin.send = function (r) reply = r; end
    local stanza = presence(opts.stats);
    stanza.attr = { from = real };
    local blocked = hooks["muc-occupant-pre-join"]({ room = room, origin = origin, stanza = stanza,
        occupant = { nick = room.jid .. "/" .. endpoint } });
    if blocked then
        return false, reply;
    end
    local occupant = {
        nick = room.jid .. "/" .. endpoint, bare_jid = real:match("^([^/]+)"),
        get_presence = function () return presence(opts.stats); end,
        each_session = function () local done = false; return function () if not done then done = true; return real; end end; end,
    };
    room.occupants[occupant.nick] = occupant;
    sessions[real] = origin;
    hooks["muc-occupant-joined"]({ room = room, occupant = occupant, origin = origin });
    return true;
end

-- 1. Закрытый вход: новых не пускаем, бывших и модераторов по токену — пускаем
local room = new_room();
check(join(room, "anna", { stats = "browser-anna" }), "guest joins an open room");
room.jitsiMetadata.chusoftLocked = true;
local ok, err = join(room, "new", { stats = "browser-new" });
check(not ok and err.text:find("закрыл вход") ~= nil, "new participant is denied when locked");
check(join(room, "anna2", { stats = "browser-anna" }), "participant who was in the meeting can reconnect");
check(join(room, "host", { user = { id = "42", moderator = "true" } }), "token moderator joins a locked room");
check(join(room, "focus", { real = "focus@auth.meet.jitsi/focus" }), "focus joins a locked room");
room.jitsiMetadata.chusoftLocked = false;
check(join(room, "new", { stats = "browser-new" }), "joins after the room is opened");

-- 2. Бан: участник удаляется и не может вернуться с тем же браузером или аккаунтом
local room2 = new_room();
join(room2, "troll", { stats = "browser-troll", user = { id = "77" } });
join(room2, "ivan", { stats = "browser-ivan" });
room2.jitsiMetadata.chusoftBans = { "troll" };
hooks["jitsi-metadata-updated"]({ room = room2, key = "chusoftBans" });
check(room2.roles[room2.jid .. "/troll"].role == "none", "banned participant is kicked by the server");
check(room2.roles[room2.jid .. "/ivan"] == nil, "others stay");
ok, err = join(room2, "troll-again", { stats = "browser-troll" });
check(not ok and err.text:find("исключил") ~= nil, "banned browser cannot come back");
check(not join(room2, "troll-other-browser", { stats = "x", user = { id = "77" } }), "banned account cannot come back");
check(join(room2, "someone", { stats = "browser-someone" }), "other people can join");
-- повтор события не исключает ещё раз
room2.roles = {};
hooks["jitsi-metadata-updated"]({ room = room2, key = "chusoftBans" });
check(next(room2.roles) == nil, "ban is applied once");
-- забаненный не считается «бывшим» участником при закрытом входе
room2.jitsiMetadata.chusoftLocked = true;
check(not join(room2, "t3", { stats = "browser-troll" }), "banned participant cannot use the reconnect exception");
-- без настройки IP не используется
check(join(room2, "same-ip", { stats = "browser-same-ip", ip = "10.0.0.5" }) == false, "locked room still denies newcomers");

-- 3. Бан по IP — только по настройке
options.chusoft_ban_by_ip = true;
load();
local room3 = new_room();
join(room3, "troll", { stats = "a", ip = "203.0.113.7" });
room3.jitsiMetadata.chusoftBans = { "troll" };
hooks["jitsi-metadata-updated"]({ room = room3, key = "chusoftBans" });
check(not join(room3, "troll2", { stats = "b", ip = "203.0.113.7" }), "with chusoft_ban_by_ip the IP is banned too");
check(join(room3, "other", { stats = "c", ip = "203.0.113.8" }), "other IPs join");

print(failures == 0 and "ALL PASSED" or (failures .. " FAILED"));
os.exit(failures == 0 and 0 or 1);
