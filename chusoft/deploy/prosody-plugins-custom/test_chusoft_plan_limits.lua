-- Автономный тест mod_chusoft_plan_limits.lua с заглушками Prosody.
-- Запуск: lua test_chusoft_plan_limits.lua (из этого каталога)

local dir = arg[0]:match("^(.*)[/\\]") or ".";

-- ---------- заглушки ----------
local now = 1000000;
os.time = function () return now; end

package.loaded["util.jid"] = {
    split = function (j)
        if not j then return nil; end
        local node, host = j:match("^([^@/]+)@([^/]+)");
        if node then return node, host; end
        return nil, j:match("^([^/]+)");
    end,
    node = function (j) return j and j:match("^([^@/]+)@") or nil; end
};

local fired = {};
_G.prosody = { events = { fire_event = function (name, data) table.insert(fired, { name = name, room = data.room }); end } };

local function stanza_builder(name, attr)
    local s = { name = name, attr = attr or {}, children = {} };
    function s:tag(n) local c = stanza_builder(n); c.parent = self; table.insert(self.children, c); return c; end
    function s:text(t) self.textv = t; return self; end
    function s:up() return self.parent or self; end
    return s;
end
package.loaded["util.stanza"] = {
    message = function (attr) return stanza_builder("message", attr); end,
    error_reply = function (stanza, typ, cond) return { error = cond }; end
};

local hooks, global_hooks, timers = {}, {}, {};
_G.module = {
    host = "conference.meet.chusoft.ru",
    get_option_string = function (_, _, d) return "meet.chusoft.ru"; end,
    get_option_number = function (_, name, d)
        if name == "chusoft_default_max_participants" then return 3; end
        if name == "chusoft_default_max_duration_min" then return 40; end
        return d;
    end,
    get_option_set = function (_, _, d)
        local set = {};
        for _, v in ipairs(d) do set[v] = true; end
        return { contains = function (_, v) return set[v] == true; end };
    end,
    hook = function (_, name, fn) hooks[name] = fn; end,
    hook_global = function (_, name, fn) global_hooks[name] = fn; end,
    add_timer = function (_, delay, fn) table.insert(timers, { at = now + delay, fn = fn }); end,
    log = function () end,
};

dofile(dir .. "/mod_chusoft_plan_limits.lua");

local function run_timers()
    local pending = timers; timers = {};
    for _, t in ipairs(pending) do
        if t.at <= now then
            local again = t.fn();
            if again then table.insert(timers, { at = now + again, fn = t.fn }); end
        else
            table.insert(timers, t);
        end
    end
end

local function new_room(name)
    local room = { jid = name .. "@conference.meet.chusoft.ru", _data = {}, occupants = {}, messages = {} };
    function room:each_occupant()
        local i = 0;
        return function ()
            i = i + 1;
            local o = self.occupants[i];
            if o then return o.nick, o; end
        end;
    end
    function room:broadcast_message(m) table.insert(self.messages, m.children[1].textv); end
    function room:destroy(_, reason) self.destroyed = reason; hooks["muc-room-destroyed"]({ room = self }); end
    function room:get_password() return self.password; end
    function room:set_password(p) self.password = p; end
    return room;
end

local function join(room, user, session)
    local real = user .. "@meet.chusoft.ru/res";
    local replies = {};
    local origin = session or {};
    origin.send = function (r) table.insert(replies, r); end
    local blocked = hooks["muc-occupant-pre-join"]({ room = room, origin = origin, stanza = { attr = { from = real } } });
    if blocked then return false, replies[1]; end
    local occ = { nick = room.jid .. "/" .. user, bare_jid = "user-" .. user .. "@meet.chusoft.ru" };
    table.insert(room.occupants, occ);
    hooks["muc-occupant-joined"]({ room = room, occupant = occ, origin = origin });
    return true;
end

local function token_session(plan, room_claim, personal)
    local s = {};
    global_hooks["jitsi-authentication-token-verified"]({ session = s,
        claims = { room = room_claim, context = { plan = plan, chusoft_room = personal } } });
    return s;
end

local failures = 0;
local function check(cond, msg)
    if cond then print("ok   " .. msg) else failures = failures + 1; print("FAIL " .. msg) end
end

-- ---------- тесты ----------

-- 1. Без токена действуют лимиты по умолчанию (3 участника).
local r1 = new_room("free");
-- focus не считается
table.insert(r1.occupants, { nick = r1.jid .. "/focus", bare_jid = "focus@auth.meet.chusoft.ru" });
check(join(r1, "a"), "default: 1st guest joins");
check(join(r1, "b"), "default: 2nd guest joins");
check(join(r1, "c"), "default: 3rd guest joins");
local ok, err = join(r1, "d");
check(not ok and err and err.error == "service-unavailable", "default: 4th guest is rejected");

-- 2. Платный организатор повышает лимит в той же комнате.
local pro = token_session({ name = "pro", max_participants = 100, max_duration_min = 0 });
check(join(r1, "owner", pro), "pro owner joins and upgrades room");
check(r1._data.chusoft_limits.max_participants == 100, "room limit is now 100");
check(join(r1, "e"), "guest joins after upgrade");

-- 3. Длительность: предупреждение за 5 минут и завершение.
timers = {}; -- таймер безлимитной комнаты r1 здесь не нужен
local r2 = new_room("timed");
local free = token_session({ name = "free", max_participants = 10, max_duration_min = 40 });
join(r2, "host", free);
now = now + 1; run_timers();
check(r2.destroyed == nil, "timed: room alive at start");
now = now + 35 * 60; run_timers();
check(#r2.messages == 1 and r2.messages[1]:find("5 мин") ~= nil, "timed: warning at 35 min");
now = now + 5 * 60; run_timers();
check(r2.destroyed ~= nil, "timed: room destroyed at 40 min");
now = now + 60; run_timers();
check(#timers == 0, "timed: timer stops after destroy");

-- 4. Повышение тарифа во время встречи снимает лимит времени.
local r3 = new_room("upgrade");
join(r3, "host", token_session({ name = "free", max_participants = 10, max_duration_min = 40 }));
now = now + 1; run_timers();
now = now + 30 * 60; run_timers();
join(r3, "boss", token_session({ name = "business", max_participants = 200, max_duration_min = 0 }));
now = now + 20 * 60; run_timers();
check(r3.destroyed == nil, "upgrade: unlimited plan keeps room alive past 40 min");

-- 5. Комната, закрытая раньше лимита, останавливает таймер.
timers = {};
local r4 = new_room("early");
join(r4, "host", token_session({ name = "free", max_participants = 10, max_duration_min = 40 }));
r4:destroy(nil, "everyone left");
now = now + 1; run_timers();
check(#timers == 0, "early: timer stops when room is destroyed");

-- 6. Постоянная комната: владелец включает пароль и зал ожидания один раз.
timers = {};
local pro = { name = "pro", max_participants = 100, max_duration_min = 0 };
local r5 = new_room("anna");
check(join(r5, "guest1"), "personal: guest before owner joins freely");
local owner = token_session(pro, "Anna", { lobby = true, password = "1234" });
join(r5, "anna", owner);
check(r5.password == "1234", "personal: owner sets room password");
check(#fired == 1 and fired[1].name == "create-lobby-room" and fired[1].room == r5, "personal: lobby created");
join(r5, "anna2", owner);
check(#fired == 1, "personal: settings applied once");

-- 7. Токен от другой комнаты ничего не меняет.
local r6 = new_room("planerka");
join(r6, "anna", token_session(pro, "anna", { lobby = true, password = "1234" }));
check(r6.password == nil and #fired == 1, "personal: settings only for the claimed room");

-- 8. Без зала ожидания и пароля.
local r7 = new_room("boris");
join(r7, "boris", token_session(pro, "boris", { lobby = false }));
check(r7.password == nil and #fired == 1, "personal: lobby off, no password");

print(failures == 0 and "ALL PASSED" or (failures .. " FAILED"));
os.exit(failures == 0 and 0 or 1);
