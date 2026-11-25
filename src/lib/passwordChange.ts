import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { setPassword, type User, verifyPassword } from "./users";

export type ChangePasswordResult = "changed" | "wrong-password" | "same";

/**
 * Смена пароля из настроек: нужен текущий пароль. Все сессии завершаются
 * (текущую вызывающий код создаёт заново), на email уходит уведомление.
 */
export async function changePassword(
  db: Db,
  mailer: Mailer | undefined,
  config: AppConfig,
  user: User,
  input: { current: string; next: string },
): Promise<ChangePasswordResult> {
  if (!(await verifyPassword(db, user.id, input.current))) {
    return "wrong-password";
  }
  if (input.current === input.next) {
    return "same";
  }
  await setPassword(db, user.id, input.next);

  if (mailer) {
    const resetUrl = `${config.appUrl}/forgot-password`;

    try {
      await mailer.send({
        to: user.email,
        subject: "Пароль изменён — Чусофт встреча",
        text:
          `Здравствуйте, ${user.name}!\n\n` +
          "Пароль вашего аккаунта Чусофт встречи изменён. На других устройствах нужно войти заново.\n\n" +
          `Если это были не вы, сразу восстановите пароль: ${resetUrl}\n\n— Чусофт встреча`,
        html:
          `<p>Здравствуйте, ${escapeHtml(user.name)}!</p>` +
          "<p>Пароль вашего аккаунта Чусофт встречи изменён. На других устройствах нужно войти заново.</p>" +
          `<p>Если это были не вы, сразу <a href="${escapeHtml(resetUrl)}">восстановите пароль</a>.</p>` +
          '<p style="color:#5b6475">— Чусофт встреча</p>',
      });
    } catch (error) {
      console.error("password change notice failed", error);
    }
  }

  return "changed";
}
