-- Чусофт встреча: режим вебинара на основе «зрителей» Jitsi (visitors).
--
-- Комната вебинара — любая комната с префиксом chusoft_webinar_prefix (по умолчанию "vebinar-"),
-- имена выдаёт кабинет для тарифа «Бизнес». В основную комнату входят только ведущий и спикеры:
-- у них JWT кабинета для этой комнаты с
--
--   "context": { "user": { "id": "42", ... }, "chusoft_webinar": { "role": "host" | "speaker" } }
--
-- Все остальные — зрители: их клиент открывает ссылку с #config.preferVisitor=true, jicofo
-- отправляет их на узлы зрителей (смотрят и слушают, могут поднять руку; ведущий может пустить
-- зрителя в основную комнату — это «повышение» Jitsi).
--
-- Что делает модуль:
--   1. Объявляет для комнат вебинара флаг muc#roominfo_visitorsEnabled. Вместе с
--      JICOFO_VISITORS_REQUIRE_MUC_CONFIG=1 и always_visitors_enabled = false у компонента зрителей
--      это значит: зрители есть только у вебинаров, обычные встречи работают как раньше
--      (переполненная бесплатная встреча не превращается в трансляцию для зрителей).
--   2. Заполняет списки room._data.participants и room._data.moderators (их понимает
--      mod_visitors_component): ведущий и спикеры проходят в основную комнату, остальных он
--      не пускает, ведущему зрители могут слать запросы на выступление.
--   3. Сам проверяет вход в основную комнату (на случай, если компонент зрителей не подключён
--      или ссылка открыта без preferVisitor): без роли вебинара и без одобренного повышения —
--      отказ с not-live-room, клиент Jitsi показывает, что встреча ещё не началась.
--   4. Платный вебинар (префикс chusoft_paid_webinar_prefix, по умолчанию "vebinar-p"): зрителя пускают
--      только с билетом — JWT кабинета с "chusoft_webinar": { "role": "viewer" } для этой комнаты.
--      Проверка стоит до компонента зрителей, то есть до перенаправления на узел зрителей. Чтобы зритель
--      не зашёл на узел зрителей напрямую, модуль подключают и к MUC узлов зрителей с
--      chusoft_webinar_visitor_node = true (там работает только эта проверка), а на узлах включают JWT.
--
-- Подключается к MUC-компоненту (conference.<domain>), рядом с mod_chusoft_plan_limits:
--   XMPP_MUC_MODULES=chusoft_plan_limits,chusoft_webinar,...
--
-- Настройки (необязательные):
--   chusoft_webinar_prefix = "vebinar-"
--   chusoft_paid_webinar_prefix = "vebinar-p"
--   chusoft_webinar_visitor_node = false -- true на узлах зрителей: только проверка билетов
--   chusoft_ignored_domains = { "auth.meet.chusoft.ru", "recorder.meet.chusoft.ru" } -- общая с лимитами
--
-- Не зависит от util.lib.lua Jitsi, чтобы работать из prosody-plugins-custom.

local jid = require "util.jid";
local st = require "util.stanza";

local muc_domain_base = module:get_option_string("muc_mapper_domain_base",
    (module.host:gsub("^conference%.", "")));
local PREFIX = module:get_option_string("chusoft_webinar_prefix", "vebinar-");
local PAID_PREFIX = module:get_option_string("chusoft_paid_webinar_prefix", "vebinar-p");
local VISITOR_NODE = module:get_option_boolean("chusoft_webinar_visitor_node", false);
local ignored_domains = module:get_option_set("chusoft_ignored_domains", {
    "auth."..muc_domain_base;
    "recorder."..muc_domain_base;
    "hidden."..muc_domain_base;
});

local DENY_TEXT = "Это вебинар: в основную комнату входят ведущий и спикеры, зрители смотрят по ссылке для зрителей";
local TICKET_TEXT = "Это платный вебинар: войдите по личной ссылке из письма с билетом";

local function room_name(room)
    return jid.node(room.jid);
end

local function is_webinar_room(room)
    local name = room_name(room);
    return name ~= nil and #name > #PREFIX and name:sub(1, #PREFIX) == PREFIX;
end

local function is_paid_room(room)
    local name = room_name(room);
    return name ~= nil and #name > #PAID_PREFIX and name:sub(1, #PAID_PREFIX) == PAID_PREFIX;
end

-- Служебные участники: из списка доменов или с поддоменов auth./recorder./hidden. любого узла
-- (на узлах зрителей jicofo и запись приходят со своих доменов).
local function is_service(real_jid)
    local _, domain = jid.split(real_jid);
    if domain == nil then
        return false;
    end
    return ignored_domains:contains(domain)
        or domain:match("^auth%.") ~= nil or domain:match("^recorder%.") ~= nil or domain:match("^hidden%.") ~= nil;
end

local function contains(list, value)
    for _, item in ipairs(list) do
        if item == value then
            return true;
        end
    end
    return false;
end

local function ensure_lists(room)
    room._data.participants = room._data.participants or {};
    room._data.moderators = room._data.moderators or {};
end

-- Роль вебинара из проверенного токена; действует только в комнате из claim room.
module:hook_global("jitsi-authentication-token-verified", function (event)
    local claims, session = event.claims, event.session;
    local context = claims and claims.context;
    local webinar = context and context.chusoft_webinar;
    local user = context and context.user;

    if type(webinar) == "table" and type(claims.room) == "string" and type(user) == "table"
        and user.id ~= nil and (webinar.role == "host" or webinar.role == "speaker" or webinar.role == "viewer") then
        session.chusoft_webinar = {
            room = claims.room:lower();
            role = webinar.role;
            -- то же значение, что mod_visitors_component берёт из session.jitsi_meet_context_user.id
            user_id = user.id;
        };
    end
end);

local function webinar_role(origin, room)
    local webinar = origin and origin.chusoft_webinar;
    if webinar and webinar.room == room_name(room) then
        return webinar;
    end
    return nil;
end

-- Платный вебинар: без билета (или роли ведущего/спикера) — отказ до компонента зрителей (приоритет 7)
-- и до перенаправления на узел зрителей.
module:hook("muc-occupant-pre-join", function (event)
    local room, origin, stanza = event.room, event.origin, event.stanza;
    if not is_paid_room(room) or is_service(stanza.attr.from) or webinar_role(origin, room) then
        return;
    end
    module:log("info", "Paid webinar %s: join without a ticket denied for %s", room.jid, tostring(stanza.attr.from));
    origin.send(st.error_reply(stanza, "cancel", "not-allowed", TICKET_TEXT));
    return true;
end, 9);

if VISITOR_NODE then
    return;
end

module:hook("muc-room-created", function (event)
    if is_webinar_room(event.room) then
        ensure_lists(event.room);
    end
end);

-- До mod_visitors_component (приоритет 7): вносим ведущего и спикеров в списки комнаты.
module:hook("muc-occupant-pre-join", function (event)
    local room = event.room;
    if not is_webinar_room(room) then
        return;
    end
    ensure_lists(room);

    local webinar = webinar_role(event.origin, room);
    if not webinar or webinar.role == "viewer" then
        return;
    end
    if not contains(room._data.participants, webinar.user_id) then
        table.insert(room._data.participants, webinar.user_id);
    end
    if webinar.role == "host" and not contains(room._data.moderators, webinar.user_id) then
        table.insert(room._data.moderators, webinar.user_id);
    end
end, 8);

-- После mod_visitors_component: собственная проверка входа в основную комнату.
module:hook("muc-occupant-pre-join", function (event)
    local room, origin, stanza, occupant = event.room, event.origin, event.stanza, event.occupant;
    if not is_webinar_room(room) or is_service(stanza.attr.from) then
        return;
    end
    local webinar = webinar_role(origin, room);
    if webinar and webinar.role ~= "viewer" then
        return;
    end

    -- Зритель, которого ведущий пустил выступать: mod_visitors_component отмечает его в метаданных.
    local visitors = room.jitsiMetadata and room.jitsiMetadata.visitors;
    if visitors and visitors.promoted and occupant and visitors.promoted[jid.resource(occupant.nick)] then
        return;
    end

    module:log("info", "Webinar %s: main room join denied for %s", room.jid, tostring(stanza.attr.from));
    origin.send(st.error_reply(stanza, "cancel", "not-allowed", DENY_TEXT)
        :tag("not-live-room", { xmlns = "jitsi:visitors" }));
    return true;
end, 6);

-- Флаг «зрители включены» только у комнат вебинара (jicofo с require-muc-config-flag читает его).
local visitors_enabled_field = {
    name = "muc#roominfo_visitorsEnabled";
    type = "boolean";
    label = "Whether visitors are enabled.";
    value = 1;
};

local function add_visitors_flag(event)
    if is_webinar_room(event.room) then
        table.insert(event.form, visitors_enabled_field);
    end
end

module:hook("muc-disco#info", add_visitors_flag);
module:hook("muc-config-form", add_visitors_flag);
