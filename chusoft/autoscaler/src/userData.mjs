/**
 * Скрипт первой загрузки машины видеомоста (cloud-init выполняет user-data, начинающийся с #!).
 * Ставит Docker, узнаёт свои адреса из сервиса метаданных и запускает jitsi/jvb,
 * который подключается к Prosody основного сервера и сам регистрируется у Jicofo.
 */

/** Значение в одинарных кавычках для shell. */
export function shellQuote(value) {
    return `'${String(value).replace(/'/g, '\'"\'"\'')}'`;
}

export function jvbUserData(c) {
    const env = {
        XMPP_SERVER: c.xmppServer,
        XMPP_DOMAIN: c.xmppDomain,
        XMPP_AUTH_DOMAIN: c.xmppAuthDomain,
        XMPP_INTERNAL_MUC_DOMAIN: c.xmppInternalMucDomain,
        JVB_AUTH_USER: c.jvbAuthUser,
        JVB_AUTH_PASSWORD: c.jvbAuthPassword,
        JVB_BREWERY_MUC: c.jvbBreweryMuc,
        JVB_PORT: '10000',
        PUBLIC_URL: c.publicUrl,
        ENABLE_COLIBRI_WEBSOCKET: '1',
        COLIBRI_REST_ENABLED: 'true',
        TZ: 'Europe/Moscow'
    };
    const envArgs = Object.entries(env)
        .map(([ k, v ]) => `  -e ${k}=${shellQuote(v)} \\`)
        .join('\n');

    return `#!/bin/bash
# Чусофт встреча: видеомост, созданный автоскейлером (chusoft/autoscaler).
set -euo pipefail
MD=http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0
PRIVATE_IP=$(curl -sf -H 'Metadata-Flavor: Google' "$MD/ip")
PUBLIC_IP=$(curl -sf -H 'Metadata-Flavor: Google' "$MD/access-configs/0/external-ip")

if ! command -v docker >/dev/null; then
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq docker.io
fi

docker run -d --name jvb --restart unless-stopped --network host \\
${envArgs}
  -e JVB_ADVERTISE_IPS="$PUBLIC_IP" \\
  -e JVB_WS_SERVER_ID="$PRIVATE_IP" \\
  ${shellQuote(c.jvbImage)}
`;
}
