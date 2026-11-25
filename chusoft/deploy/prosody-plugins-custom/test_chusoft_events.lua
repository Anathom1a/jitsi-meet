-- Автономный тест mod_chusoft_events.lua с заглушками Prosody.
-- Запуск: lua test_chusoft_events.lua (из этого каталога)

local dir = arg[0]:match("^(.*)[/\\]") or ".";
local now = 1764064800;
os.time = function () return now; end

package.loaded["util.jid"] = {
    split = function (j)
        if not j then return nil; end
        local node, host, res = j:match("^([^@/]+)@([^/]+)/?(.*)$");
        if node then return node, host, res ~= "" and res or nil; end
        return nil, j:match("^([^/]+)");
    end,
    node = function (j) return j and j:match("^([^@/]+)@") or nil; end
};

-- простой JSON-кодировщик для проверки (порядок ключей не важен — сравниваем таблицы)
local requests = {};
package.loaded["util.json"] = { encode = function (t) return t; end };
package.loaded["net.http"] = {
    request = function (url, opts, cb)
        table.insert(requests, { url = url, opts = opts });
        cb("", 200);
    end
};
local next_id = 0;
package.loaded["util.uuid"] = { generate = function () next_id = next_id + 1; return "meeting-"..next_id; end };

local hooks = {};
local options = { chusoft_events_url = "https://my.chusoft.ru/api/meet/events", chusoft_events_secret = "s3cret" };
_G.module = {
    host = "conference.meet.chusoft.ru",
    get_option_string = function (_, name, d)
        if name == "muc_mapper_domain_base" then return "meet.chusoft.ru"; end
        return options[name] or d;
    end,
    get_option_set = function (_, _, d)
        local set = {};
        for _, v in ipairs(d) do set[v] = true; end
        return { contains = function (_, v) return set[v] == true; end };
    end,
    hook = function (_, name, fn) hooks[name] = fn; end,
    log = function () end,
};

dofile(dir .. "/mod_chusoft_events.lua");

local failures = 0;
local function check(cond, msg)
    if cond then print("ok   " .. msg) else failures = failures + 1; print("FAIL " .. msg) end
end

local function presence(nick)
    return { get_child_text = function (_, name, xmlns)
        if name == "nick" and xmlns == "http://jabber.org/protocol/nick" then return nick; end
    end };
end

local function occupant(room, res, name, real)
    return {
        nick = room.jid .. "/" .. res,
        bare_jid = real or (res .. "@meet.chusoft.ru"),
        get_presence = function () return presence(name); end,
    };
end

local room = { jid = "planerka@conference.meet.chusoft.ru", _data = {} };

-- focus и запись не учитываются
hooks["muc-occupant-joined"]({ room = room, occupant = occupant(room, "focus", nil, "focus@auth.meet.chusoft.ru") });
hooks["muc-occupant-joined"]({ room = room, occupant = occupant(room, "rec1", "Recorder", "rec@recorder.meet.chusoft.ru") });
check(#requests == 0, "service occupants are ignored");

-- организатор с токеном
local owner = occupant(room, "a1b2c3d4", "Анна");
hooks["muc-occupant-joined"]({ room = room, occupant = owner, origin = { jitsi_meet_context_user = { id = 42 } } });
local r = requests[1];
check(r.url == "https://my.chusoft.ru/api/meet/events", "posts to the configured URL");
check(r.opts.headers.Authorization == "Bearer s3cret", "sends the shared secret");
check(r.opts.body.type == "joined" and r.opts.body.meeting == "meeting-1" and r.opts.body.room == "planerka",
    "joined event with meeting id and room");
check(r.opts.body.occupant.id == "a1b2c3d4" and r.opts.body.occupant.name == "Анна"
    and r.opts.body.occupant.user_id == "42", "occupant id, display name and token user id");
check(r.opts.body.ts == now, "timestamp");

-- гость без токена
now = now + 60;
hooks["muc-occupant-joined"]({ room = room, occupant = occupant(room, "e5f6", "Гость"), origin = {} });
check(requests[2].opts.body.meeting == "meeting-1" and requests[2].opts.body.occupant.user_id == nil,
    "guest: same meeting, no user id");

-- выход и завершение
now = now + 600;
hooks["muc-occupant-left"]({ room = room, occupant = owner });
check(requests[3].opts.body.type == "left" and requests[3].opts.body.occupant.id == "a1b2c3d4", "left event");
hooks["muc-occupant-left"]({ room = room, occupant = occupant(room, "focus", nil, "focus@auth.meet.chusoft.ru") });
check(#requests == 3, "focus leaving is ignored");
hooks["muc-room-destroyed"]({ room = room });
hooks["muc-room-destroyed"]({ room = room });
check(requests[4].opts.body.type == "ended" and #requests == 4, "ended once");

-- новая комната — новая встреча; комната без участников не шлёт ended
local empty = { jid = "empty@conference.meet.chusoft.ru", _data = {} };
hooks["muc-room-destroyed"]({ room = empty });
check(#requests == 4, "room without participants sends nothing");
local room2 = { jid = "sales@conference.meet.chusoft.ru", _data = {} };
hooks["muc-occupant-joined"]({ room = room2, occupant = occupant(room2, "x1", "Б"), origin = {} });
check(requests[5].opts.body.meeting == "meeting-2", "new room gets a new meeting id");

print(failures == 0 and "ALL PASSED" or (failures .. " FAILED"));
os.exit(failures == 0 and 0 or 1);
