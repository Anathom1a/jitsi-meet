import { createHash, createHmac } from "node:crypto";

import type { S3Config } from "./config";

/**
 * Подписанные ссылки S3 (AWS Signature V4, подпись в строке запроса) без SDK.
 * Yandex Object Storage и Selectel принимают тот же формат. Обращение по пути: {endpoint}/{bucket}/{key}.
 */

/** Кодирование по RFC 3986, как требует SigV4; в пути «/» не кодируется. */
export function uriEncode(value: string, keepSlash = false): string {
  return Array.from(new TextEncoder().encode(value))
    .map((byte) => {
      const ch = String.fromCharCode(byte);

      return /[A-Za-z0-9\-._~]/.test(ch) || (keepSlash && ch === "/") ? ch : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export interface SignInput {
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  host: string;
  /** Путь без кодирования, начинается с «/» */
  path: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  expiresSec: number;
  now: Date;
  /** Дополнительные параметры строки запроса (например, response-content-disposition) */
  query?: Record<string, string>;
}

/** Строка запроса с подписью SigV4 (подписывается только заголовок host). */
export function signQuery(input: SignInput): string {
  const date = amzDate(input.now);
  const scope = `${date.slice(0, 8)}/${input.region}/s3/aws4_request`;
  const params: Record<string, string> = {
    ...input.query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${input.accessKeyId}/${scope}`,
    "X-Amz-Date": date,
    "X-Amz-Expires": String(input.expiresSec),
    "X-Amz-SignedHeaders": "host",
  };
  const query = Object.keys(params)
    .sort()
    .map((key) => `${uriEncode(key)}=${uriEncode(params[key])}`)
    .join("&");
  const canonical = [input.method, uriEncode(input.path, true), query, `host:${input.host}`, "", "host", "UNSIGNED-PAYLOAD"].join(
    "\n",
  );
  const stringToSign = ["AWS4-HMAC-SHA256", date, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
  const key = ["s3", "aws4_request"].reduce<Buffer>(
    (acc, part) => hmac(acc, part),
    hmac(hmac(`AWS4${input.secretAccessKey}`, date.slice(0, 8)), input.region),
  );

  return `${query}&X-Amz-Signature=${hmac(key, stringToSign).toString("hex")}`;
}

export function s3Configured(s3: S3Config): boolean {
  return Boolean(s3.bucket && s3.accessKeyId && s3.secretAccessKey);
}

/** Подписанная ссылка на объект хранилища. */
export function presignUrl(
  s3: S3Config,
  method: SignInput["method"],
  key: string,
  options: { expiresSec?: number; now?: Date; downloadName?: string } = {},
): string {
  const url = new URL(s3.endpoint);
  const path = `${url.pathname.replace(/\/$/, "")}/${s3.bucket}/${key}`;
  const query = options.downloadName
    ? { "response-content-disposition": `attachment; filename*=UTF-8''${uriEncode(options.downloadName)}` }
    : undefined;

  return `${url.origin}${uriEncode(path, true)}?${signQuery({
    method,
    host: url.host,
    path,
    region: s3.region,
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
    expiresSec: options.expiresSec ?? 15 * 60,
    now: options.now ?? new Date(),
    query,
  })}`;
}

/** Удаляет объект. Отсутствующий объект — не ошибка (S3 отвечает 204). */
export async function deleteObject(s3: S3Config, key: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(presignUrl(s3, "DELETE", key, { expiresSec: 60 }), {
    method: "DELETE",
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok && response.status !== 404) {
    throw new Error(`S3 DELETE ${key}: HTTP ${response.status}`);
  }
}
