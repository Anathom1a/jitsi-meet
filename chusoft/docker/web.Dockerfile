# Веб-образ Чусофт встречи: стандартный jitsi/web, в котором сайт заменён сборкой ветки chusoft.
#
# Собирается в GitHub Actions (.github/workflows/chusoft-images.yml): сборке нужно ~10 ГБ памяти,
# на рабочем сервере её не запускать. Перед сборкой образа: `make source-package`, архив
# jitsi-meet.tar.bz2 кладётся рядом с этим файлом (контекст сборки — chusoft/docker).
#
# Настройки из chusoft/deploy/web дописываются к стандартным при сборке, поэтому на сервере
# не нужно класть custom-config.js в каталог конфигурации.
ARG JITSI_TAG=stable-11509-1
FROM ghcr.io/jitsi/web:${JITSI_TAG}

USER root

COPY jitsi-meet.tar.bz2 /tmp/jitsi-meet.tar.bz2
COPY web/custom-config.js /tmp/chusoft-config.js
COPY web/custom-interface_config.js /tmp/chusoft-interface_config.js
COPY branding.json /tmp/chusoft-branding.json

RUN set -eu; \
    tar xjf /tmp/jitsi-meet.tar.bz2 -C /tmp; \
    # config.js генерирует сам образ из переменных окружения: свой не нужен.
    rm -f /tmp/jitsi-meet/config.js; \
    # interface_config.js образ берёт из /defaults и дописывает к нему custom-interface_config.js.
    mv /tmp/jitsi-meet/interface_config.js /defaults/interface_config.js; \
    cat /tmp/chusoft-interface_config.js >> /defaults/interface_config.js; \
    # .well-known в стандартном образе — ссылка в /run/web: не трогаем её.
    rm -rf /tmp/jitsi-meet/.well-known; \
    cp -a /tmp/jitsi-meet/. /usr/share/jitsi-meet/; \
    cp /tmp/chusoft-branding.json /usr/share/jitsi-meet/static/chusoft-branding.json; \
    # Настройки Чусофт — в конце config.js, после настроек из переменных окружения.
    # В шаблоне нельзя «{{»: tpl принял бы это за подстановку.
    if grep -q '{{' /tmp/chusoft-config.js; then echo 'custom-config.js: «{{» нельзя' >&2; exit 1; fi; \
    { printf '\n'; cat /tmp/chusoft-config.js; } >> /defaults/settings-config.js; \
    rm -rf /tmp/jitsi-meet /tmp/jitsi-meet.tar.bz2 /tmp/chusoft-*

USER s6
