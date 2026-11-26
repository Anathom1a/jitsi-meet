import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Шифрование секретов пользователей в базе (AES-256-GCM): ключи ЮKassa организаторов, токены CRM.
 * Формат: v1.<iv>.<tag>.<шифртекст> в base64url. Ключ — DATA_ENCRYPTION_KEY (32 байта в hex или base64).
 */

export function parseKey(value: string): Buffer | null {
  const trimmed = value.trim();
  const key = /^[0-9a-f]{64}$/i.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "base64");

  return key.length === 32 ? key : null;
}

export function encryptionAvailable(keyValue: string): boolean {
  return parseKey(keyValue) !== null;
}

export function seal(keyValue: string, plaintext: string): string {
  const key = parseKey(keyValue);

  if (!key) {
    throw new Error("DATA_ENCRYPTION_KEY не задан или неверной длины");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function open(keyValue: string, sealed: string): string {
  const key = parseKey(keyValue);
  const [version, iv, tag, data] = sealed.split(".");

  if (!key || version !== "v1" || !iv || !tag || data === undefined) {
    throw new Error("Не удалось расшифровать секрет");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));

  decipher.setAuthTag(Buffer.from(tag, "base64url"));

  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
