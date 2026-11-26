-- Автономный тест mod_chusoft_webinar.lua с заглушками Prosody.
-- Запуск: lua test_chusoft_webinar.lua (из этого каталога)

local dir = arg[0]:match("^(.*)[/\\]") or ".";

-- ---------- заглушки ----------
package.loaded["util.jid"] = {
    split = function (j)
        if not j then return nil; end
        local node, host = j:match("^([^@/]+)@([^/]+)");
        if node then return node, host; end
        return nil, j:match("^([^/]+)");
    end,
    node = function (j) return j and j:match("^([^@/]+)@") or nil; end,
    resource = function (j) return j and j:match("/(.+)$") or nil; end,
};

package.loaded["util.stanza"] = {
    error_reply = function (_, typ, cond, text)
        local reply = { error = cond, text = text, children = {} };
        function reply:tag(name, attr) table.insert(self.children, { name = name, attr = attr }); return self; end
        return reply;
    end
};

local hooks, global_hooks = {}, {};
local options = {};
_G.module = {
    host = "conference.meet.chusoft.ru",
    get_option_string = function (_, name, d)
        if name == "muc_mapper_domain_base" then return "meet.chusoft.ru"; end
        return d;
    end,
    get_option_boolean = function (_, name, d)
        if options[name] ~= nil then return options[name]; end
        return d;
    end,
    get_option_set = function (_, _, d)
        local set = {};
        for _, v in ipairs(d) do set[v] = true; end
        return { contains = function (_, v) return set[v] == true; end };
    end,
    hook = function (_, name, fn, priority)
        hooks[name] = hooks[name] or {};
        table.insert(hooks[name], { fn = fn, priority = priority or 0 });
        table.sort(hooks[name], function (a, b) return a.priority > b.priority; end);
    end,
    hook_global = function (_, name, fn) global_hooks[name] = fn; end,
    log = function () end,
};

local function load_module()
    for k in pairs(hooks) do hooks[k] = nil; end
    for k in pairs(global_hooks) do global_hooks[k] = nil; end
    dofile(dir .. "/mod_chusoft_webinar.lua");
end

load_module();

-- Как в Prosody: обработчики по убыванию приоритета, true останавливает цепочку.
-- extra — обработчик «mod_visitors_component» с приоритетом 7.
local function fire(name, event, extra)
    local list = {};
    for _, h in ipairs(hooks[name] or {}) do table.insert(list, h); end
    if extra then
        table.insert(list, { fn = extra, priority = 7 });
        table.sort(list, function (a, b) return a.priority > b.priority; end);
    end
    for _, h in ipairs(list) do
        local result = h.fn(event);
        if result ~= nil then return result; end
    end
end

local function new_room(name)
    local room = { jid = name .. "@conference.meet.chusoft.ru", _data = {} };
    fire("muc-room-created", { room = room });
    return room;
end

local function token_session(room_claim, role, user_id)
    local s = {};
    global_hooks["jitsi-authentication-token-verified"]({ session = s, claims = {
        room = room_claim,
        context = { user = { id = user_id or "1", name = "Тест" }, chusoft_webinar = role and { role = role } or nil },
    } });
    return s;
end

local function join(room, nick, session, from, visitors_hook)
    local replies = {};
    local origin = session or {};
    origin.send = function (r) table.insert(replies, r); end
    local blocked = fire("muc-occupant-pre-join", {
        room = room, origin = origin,
        stanza = { attr = { from = from or (nick .. "@meet.chusoft.ru/res") } },
        occupant = { nick = room.jid .. "/" .. nick },
    }, visitors_hook);
    return not blocked, replies[1];
end

local failures = 0;
local function check(cond, msg)
    if cond then print("ok   " .. msg) else failures = failures + 1; print("FAIL " .. msg) end
end

local function has_flag(room)
    local form = {};
    fire("muc-disco#info", { room = room, form = form });
    return #form == 1 and form[1].name == "muc#roominfo_visitorsEnabled";
end

-- ---------- тесты ----------

-- 1. Обычная комната: модуль ни во что не вмешивается.
local plain = new_room("planerka");
check(join(plain, "guest"), "plain room: guest joins");
check(plain._data.participants == nil, "plain room: no participant list");
check(not has_flag(plain), "plain room: no visitors flag");

-- 2. Вебинар: флаг зрителей и пустые списки с момента создания.
local web = new_room("vebinar-abc123");
check(has_flag(web), "webinar: visitors flag announced");
local form = {};
fire("muc-config-form", { room = web, form = form });
check(#form == 1, "webinar: visitors flag in config form");
check(type(web._data.participants) == "table" and #web._data.participants == 0, "webinar: empty participant list");

-- 3. Гость без токена не попадает в основную комнату.
local ok, err = join(web, "viewer");
check(not ok and err.error == "not-allowed", "webinar: guest is denied");
check(err.children[1].name == "not-live-room", "webinar: denial carries not-live-room");

-- 4. Обычный токен (без роли вебинара) тоже не пускает.
ok = join(web, "random", token_session("vebinar-abc123", nil, "9"));
check(not ok, "webinar: token without webinar role is denied");

-- 5. Роль вебинара для другой комнаты не действует.
ok = join(web, "other", token_session("vebinar-zzz999", "host", "8"));
check(not ok, "webinar: role for another room is denied");

-- 6. Ведущий и спикер входят и попадают в списки.
check(join(web, "host", token_session("vebinar-ABC123", "host", "42")), "webinar: host joins");
check(join(web, "speaker", token_session("vebinar-abc123", "speaker", "43")), "webinar: speaker joins");
check(#web._data.participants == 2 and web._data.participants[1] == "42" and web._data.participants[2] == "43",
    "webinar: host and speaker are participants");
check(#web._data.moderators == 1 and web._data.moderators[1] == "42", "webinar: only host is moderator");
join(web, "host2", token_session("vebinar-abc123", "host", "42"));
check(#web._data.participants == 2, "webinar: rejoin does not duplicate");

-- 7. Служебные участники (focus, запись) проходят.
check(join(web, "focus", nil, "focus@auth.meet.chusoft.ru/focus"), "webinar: focus joins");
check(join(web, "rec", nil, "rec@recorder.meet.chusoft.ru/x"), "webinar: recorder joins");

-- 8. Повышенный зритель: mod_visitors_component (приоритет 7) отмечает его — модуль пропускает.
local function visitors_component(event)
    if event.occupant.nick:match("/promoted$") then
        event.room.jitsiMetadata = { visitors = { promoted = { promoted = true } } };
        return nil;
    end
    return true; -- компонент зрителей сам отказывает
end
check(join(web, "promoted", nil, nil, visitors_component), "webinar: promoted visitor joins");
-- компонент видит списки, заполненные до него (приоритет 8 > 7)
local seen;
join(web, "host3", token_session("vebinar-abc123", "speaker", "44"), nil, function (event)
    seen = #event.room._data.participants; return nil;
end);
check(seen == 3, "webinar: lists are filled before mod_visitors_component");

-- 9. Префикс без имени — не вебинар.
check(not has_flag(new_room("vebinar-")), "bare prefix is not a webinar");

-- 10. Зритель с билетом в основную комнату не проходит и в списки не попадает.
local viewer_in_main = join(web, "ticket", token_session("vebinar-abc123", "viewer", "ticket-x"));
check(not viewer_in_main, "webinar: viewer ticket does not open the main room");
check(#web._data.participants == 3, "webinar: viewer is not added to participants");

-- 11. Платный вебинар: без билета отказ до компонента зрителей, с билетом — дальше к нему.
local paid = new_room("vebinar-p0123456789a");
check(has_flag(paid), "paid webinar: visitors flag announced");
local reached;
local function visitors_redirect(event) reached = event.occupant.nick; return true; end
local ok_paid, err_paid = join(paid, "free-rider", nil, nil, visitors_redirect);
check(not ok_paid and err_paid.error == "not-allowed" and reached == nil, "paid webinar: no ticket — denied before visitors");
check(err_paid.text:find("билет") ~= nil, "paid webinar: denial explains the ticket");
ok_paid = join(paid, "other-ticket", token_session("vebinar-p999999999999", "viewer", "t2"), nil, visitors_redirect);
check(not ok_paid and reached == nil, "paid webinar: ticket for another room is denied");
join(paid, "buyer", token_session("vebinar-P0123456789A", "viewer", "t1"), nil, visitors_redirect);
check(reached ~= nil and reached:match("/buyer$") ~= nil, "paid webinar: ticket holder reaches the visitors component");
check(join(paid, "host", token_session("vebinar-p0123456789a", "host", "42")), "paid webinar: host joins");
check(join(paid, "focus", nil, "focus@auth.meet.chusoft.ru/focus"), "paid webinar: focus joins");
-- обычный вебинар билета не требует (до компонента зрителей доходит гость)
reached = nil;
join(new_room("vebinar-0123456789ab"), "guest", nil, nil, visitors_redirect);
check(reached ~= nil, "free webinar: guest reaches the visitors component");

-- 12. Узел зрителей: только проверка билетов, без флагов и списков.
options.chusoft_webinar_visitor_node = true;
load_module();
local vroom = new_room("vebinar-p0123456789a");
check(vroom._data.participants == nil and not has_flag(vroom), "visitor node: no lists and flags");
local vok = join(vroom, "free-rider", nil, "x@meet.chusoft.ru/r");
check(not vok, "visitor node: no ticket — denied");
check(join(vroom, "buyer", token_session("vebinar-p0123456789a", "viewer", "t1")), "visitor node: ticket holder joins");
check(join(vroom, "focus", nil, "focus@auth.v1.meet.chusoft.ru/focus"), "visitor node: focus from its auth domain joins");
check(join(new_room("vebinar-0123456789ab"), "guest"), "visitor node: free webinar guest joins");
options.chusoft_webinar_visitor_node = nil;

print(failures == 0 and "\nВсе проверки пройдены" or ("\nОшибок: " .. failures));
os.exit(failures == 0 and 0 or 1);
