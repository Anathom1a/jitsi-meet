# Prosody Чусофт встречи: стандартный jitsi/prosody со своими модулями (chusoft/deploy/prosody-plugins-custom).
# Модули лежат в /prosody-plugins-custom — этот каталог уже есть в plugin_paths образа.
# Включаются переменными XMPP_MUC_MODULES / XMPP_MODULES (chusoft/deploy/env.example).
# Не монтируйте поверх /prosody-plugins-custom том — он скроет модули из образа.
ARG JITSI_TAG=stable-11509-1
FROM ghcr.io/jitsi/prosody:${JITSI_TAG}

# /prosody-plugins-custom объявлен в базовом образе как VOLUME: RUN после этого не сохраняется,
# а COPY сохраняется и при запуске попадает в анонимный том. Поэтому только COPY с нужными правами.
COPY --chmod=0644 prosody-plugins-custom/mod_chusoft_*.lua /prosody-plugins-custom/
