#!/bin/bash
# Чусофт встреча: обработка готовой записи на сервере Jibri.
# Jibri вызывает скрипт с каталогом записи (JIBRI_FINALIZE_RECORDING_SCRIPT_PATH). Скрипт:
#   1) делает звуковую дорожку для ИИ-конспекта (моно, 16 кГц, Opus 24 кбит/с — час речи ≈ 11 МБ);
#   2) загружает видео и дорожку в S3 (Yandex Object Storage / Selectel) подписью SigV4 средствами curl;
#   3) сообщает кабинету (POST /api/meet/recordings), кабинет отдаёт запись владельцу комнаты;
#   4) удаляет локальные файлы. При ошибке файлы остаются — их можно отправить повторно, запустив скрипт вручную.
# Нужны: bash, curl ≥ 7.75, ffmpeg и ffprobe (есть в образе jitsi/jibri).
# Настройки — переменные окружения контейнера jibri (см. chusoft/recorder/env.example).
set -euo pipefail

DIR="${1:?usage: finalize.sh <каталог записи>}"
: "${S3_BUCKET:?}" "${S3_ACCESS_KEY_ID:?}" "${S3_SECRET_ACCESS_KEY:?}" "${RECORDINGS_URL:?}" "${RECORDINGS_SECRET:?}"
S3_ENDPOINT="${S3_ENDPOINT:-https://storage.yandexcloud.net}"
S3_REGION="${S3_REGION:-ru-central1}"

log() { echo "[chusoft-finalize] $*" >&2; }

VIDEO=$(find "$DIR" -maxdepth 1 -type f -name '*.mp4' | head -n 1)
if [ -z "$VIDEO" ]; then
  log "в $DIR нет mp4 — пропускаем"
  exit 0
fi

# Имя комнаты из metadata.json Jibri: "meeting_url": "https://meet.chusoft.ru/<комната>"
ROOM=""
if [ -f "$DIR/metadata.json" ]; then
  ROOM=$(sed -n 's/.*"meeting_url"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$DIR/metadata.json" | head -n 1 | sed 's#.*/##; s/[?#].*//')
fi
if [ -z "$ROOM" ]; then
  # запасной вариант — имя файла Jibri: <комната>_<дата>.mp4
  ROOM=$(basename "$VIDEO" .mp4 | sed 's/_[0-9-]*$//')
fi
ROOM=$(printf '%s' "$ROOM" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9-')
if [ -z "$ROOM" ]; then
  ROOM=unknown
fi

STAMP=$(date -u +%Y-%m-%d_%H-%M-%S)
RAND=$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n')
BASE="recordings/$ROOM/${STAMP}-${RAND}"
AUDIO="$DIR/chusoft-audio.ogg"

DURATION=$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$VIDEO" 2>/dev/null | cut -d. -f1 || true)
SIZE=$(stat -c %s "$VIDEO")
STARTED=$(stat -c %W "$VIDEO" 2>/dev/null || echo 0)
if [ "${STARTED:-0}" -le 0 ] && [ -n "${DURATION:-}" ]; then
  STARTED=$(( $(date +%s) - DURATION ))
fi

AUDIO_KEY=""
if ffmpeg -nostdin -loglevel error -y -i "$VIDEO" -vn -ac 1 -ar 16000 -c:a libopus -b:a 24k "$AUDIO"; then
  AUDIO_KEY="$BASE.ogg"
else
  log "не удалось выделить звук — запись сохранится без конспекта"
fi

upload() { # <файл> <ключ> <content-type>
  curl -fsS --retry 3 --retry-all-errors --max-time 7200 \
    --aws-sigv4 "aws:amz:${S3_REGION}:s3" --user "${S3_ACCESS_KEY_ID}:${S3_SECRET_ACCESS_KEY}" \
    -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" -H "Content-Type: $3" \
    -T "$1" "${S3_ENDPOINT%/}/${S3_BUCKET}/$2" >/dev/null
}

upload "$VIDEO" "$BASE.mp4" video/mp4
if [ -n "$AUDIO_KEY" ]; then
  upload "$AUDIO" "$AUDIO_KEY" audio/ogg
fi
log "загружено: $BASE.mp4 ($SIZE байт)"

JSON="{\"room\":\"$ROOM\",\"key\":\"$BASE.mp4\",\"size_bytes\":$SIZE"
[ -n "$AUDIO_KEY" ] && JSON="$JSON,\"audio_key\":\"$AUDIO_KEY\""
[ -n "${DURATION:-}" ] && JSON="$JSON,\"duration_sec\":$DURATION"
[ "${STARTED:-0}" -gt 0 ] && JSON="$JSON,\"started_at\":$STARTED"
JSON="$JSON}"

curl -fsS --retry 5 --retry-all-errors --max-time 60 -X POST \
  -H "Authorization: Bearer ${RECORDINGS_SECRET}" -H "Content-Type: application/json" \
  --data "$JSON" "$RECORDINGS_URL" >/dev/null
log "кабинет уведомлён: $ROOM"

rm -f -- "$VIDEO" "$AUDIO" "$DIR/metadata.json"
rmdir -- "$DIR" 2>/dev/null || true
