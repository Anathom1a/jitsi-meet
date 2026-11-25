import Link from "next/link";

export const metadata = { title: "Аккаунт удалён — Чусофт встреча", robots: { index: false } };

export default function AccountDeletedPage() {
  return (
    <div className="card auth">
      <h1>Аккаунт удалён</h1>
      <div className="alert ok">
        Персональные данные стёрты, автопродление отключено. Подтверждение отправлено на ваш email.
      </div>
      <p className="muted">Будем рады видеть вас снова — зарегистрироваться можно с тем же адресом.</p>
      <Link href="/" className="btn btn-secondary">
        На главную
      </Link>
    </div>
  );
}
