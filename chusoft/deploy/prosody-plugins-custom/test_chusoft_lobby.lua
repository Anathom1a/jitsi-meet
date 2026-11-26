-- Автономный тест mod_chusoft_lobby.lua и mod_chusoft_lobby_http.lua с заглушками Prosody.
-- Запуск: lua test_chusoft_lobby.lua (из этого каталога)

local dir = arg[0]:match("^(.*)[/\\]") or ".";
local now = 1764064800;
os.time = function () return now; end

package.loaded["util.jid"] = {
    bare = function (j) return j and j:match("^([^/]+)") or nil; end,
    node = function (j) return j and j:match("^([^@/]+)@") or nil; end,
};
local requests = {};
package.loaded["util.json"] = {
    encode = function (t) return t; end,
    decode = function (s) if type(s) == "table" then return s; end error("bad json"); end,
};
package.loaded["net.http"] = { request = function (url, opts, cb) table.insert(requests, { url = url, opts = opts }); cb("", 202); end };
local next_id = 0;
package.loaded["util.uuid"] = { generate = function () next_id = next_id + 1; return "abcdef12-0000-0000-0000-00000000000" .. next_id; end };
package.loaded["util.hashes"] = { sha256 = function (s) return "h:" .. s; end };

local options = { chusoft_events_url = "https://my.chusoft.ru/api/meet/events", chusoft_events_secret = "s3cret" };
local hooks, provided = {}, nil;
local function new_module(host)
    return {
        host = host,
        get_option_string = function (_, name, d) return options[name] or d; end,
        hook = function (_, name, fn) hooks[name] = fn; end,
        log = function () end,
        depends = function () end,
        provides = function (_, _, def) provided = def; end,
    };
end

_G.module = new_module("conference.meet.jitsi");
dofile(dir .. "/mod_chusoft_lobby.lua");

local failures = 0;
local function check(cond, msg)
    if cond then print("ok   " .. msg) else failures = failures + 1; print("FAIL " .. msg) end
end

local affiliations = {};
local room = {
    jid = "anna-room@conference.meet.jitsi",
    _data = { lobbyroom = "anna-room@lobby.meet.jitsi" },
    get_members_only = function () return true; end,
    get_affiliation = function (_, j) return affiliations[package.loaded["util.jid"].bare(j)]; end,
    set_affiliation = function (_, _, j, aff) affiliations[j] = aff; end,
};

local function knock(from, name, r)
    hooks["muc-occupant-pre-join"]({
        room = r or room,
        occupant = { nick = (r or room).jid .. "/" .. (name or "x") },
        stanza = { attr = { from = from }, get_child_text = function (_, tag) if tag == "nick" then return name; end end },
    });
end

-- 1. Гость без членства стучится: событие в кабинет
knock("guest1@meet.jitsi/res1", "Иван");
check(#requests == 1, "knock is sent");
local body = requests[1].opts.body;
check(body.type == "knock" and body.room == "anna-room" and body.knock.name == "Иван" and body.knock.id:match("^k%w+$"),
    "knock event: room, name, id");
check(requests[1].opts.headers.Authorization == "Bearer s3cret", "shared secret");
check(body.knock.jid == nil, "guest JID is not sent to the cabinet");

-- 2. Переподключение того же гостя не шлёт повтор; через 2 минуты — шлёт
knock("guest1@meet.jitsi/res2", "Иван");
check(#requests == 1, "repeated knock within 2 minutes is ignored");

-- 3. Участник с членством, комната без зала ожидания, гость без имени — без событий
affiliations["member@meet.jitsi"] = "member";
knock("member@meet.jitsi/r", "Член");
local open_room = { jid = "open@conference.meet.jitsi", _data = {}, get_members_only = function () return false; end,
    get_affiliation = function () return nil; end };
knock("g@meet.jitsi/r", "Гость", open_room);
knock("noname@meet.jitsi/r", nil);
check(#requests == 1, "members, rooms without lobby and nameless guests are ignored");

-- 4. HTTP: впустить по id стука
_G.prosody = { hosts = { ["conference.meet.jitsi"] = { modules = { muc = {
    get_room_from_jid = function (j) if j == room.jid then return room; end end,
} } } } };
_G.module = new_module("meet.jitsi");
dofile(dir .. "/mod_chusoft_lobby_http.lua");
local approve = provided.route["POST /approve"];
local function call(auth, data)
    return approve({ request = { headers = { authorization = auth }, body = data } });
end

check(provided.default_path == "/chusoft-lobby", "endpoint path");
check(call("Bearer wrong", { room = "anna-room", knock = body.knock.id }).status_code == 401, "wrong secret is rejected");
check(call("Bearer s3cret", { room = "anna-room" }).status_code == 400, "bad request is rejected");
check(call("Bearer s3cret", { room = "anna-room", knock = "kunknown" }).status_code == 404, "unknown knock: 404");
local ok = call("Bearer s3cret", { room = "Anna-Room", knock = body.knock.id });
check(ok.status_code == 200 and affiliations["guest1@meet.jitsi"] == "member", "guest gets membership");
check(call("Bearer s3cret", { room = "anna-room", knock = body.knock.id }).status_code == 404, "knock works once");

-- 5. Вошедший гость убирает свои стуки
now = now + 300;
knock("guest2@meet.jitsi/r", "Ольга");
check(#requests == 2, "another guest knocks");
hooks["muc-occupant-joined"]({ room = room, occupant = { bare_jid = "guest2@meet.jitsi" } });
check(call("Bearer s3cret", { room = "anna-room", knock = requests[2].opts.body.knock.id }).status_code == 404,
    "joined guest's knock is removed");

print(failures == 0 and "ALL PASSED" or (failures .. " FAILED"));
os.exit(failures == 0 and 0 or 1);
