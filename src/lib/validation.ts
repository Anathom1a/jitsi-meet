import * as z from "zod";

export const PasswordSchema = z
  .string()
  .min(8, { error: "Пароль — от 8 символов" })
  .max(200)
  .regex(/[A-Za-zА-Яа-яЁё]/, { error: "Добавьте в пароль букву" })
  .regex(/[0-9]/, { error: "Добавьте в пароль цифру" });

export const EmailSchema = z.email({ error: "Проверьте email" }).trim();
