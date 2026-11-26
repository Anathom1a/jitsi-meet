"use client";

import { type ChangeEvent, useActionState, useEffect, useState } from "react";

import { type FormState, saveBrandingAction } from "../actions";

interface Props {
  accentColor: string;
  backgroundColor: string;
  logoClickUrl: string;
  logoUrl: string;
  backgroundUrl: string | null;
  virtualBackgroundUrl: string | null;
  virtualBackgroundDefault: boolean;
}

/** Выбранный файл как адрес для предпросмотра; адрес освобождается при смене файла. */
function useFilePreview(): [ string | null, (e: ChangeEvent<HTMLInputElement>) => void ] {
  const [ url, setUrl ] = useState<string | null>(null);

  useEffect(() => () => {
    if (url) {
      URL.revokeObjectURL(url);
    }
  }, [ url ]);

  return [ url, e => setUrl(e.target.files?.[0] ? URL.createObjectURL(e.target.files[0]) : null) ];
}

export function BrandingForm(props: Props) {
  const [ state, action, pending ] = useActionState<FormState | undefined, FormData>(saveBrandingAction, undefined);
  const [ accent, setAccent ] = useState(props.accentColor);
  const [ background, setBackground ] = useState(props.backgroundColor);
  const [ logoPreview, onLogo ] = useFilePreview();
  const [ backgroundPreview, onBackground ] = useFilePreview();
  const backgroundImage = backgroundPreview ?? props.backgroundUrl;
  const [ virtualPreview, onVirtual ] = useFilePreview();
  const virtualImage = virtualPreview ?? props.virtualBackgroundUrl;

  return (
    <div className="grid-2">
      <form action={action} className="card" noValidate>
        {state?.done ? <div className="alert ok">{state.done}</div> : null}
        {state?.error ? <div className="alert">{state.error}</div> : null}
        <div className="row" style={{ gap: 24 }}>
          <div className="field">
            <label htmlFor="b-accent">Фирменный цвет кнопок</label>
            <input id="b-accent" name="accentColor" type="color" value={accent} onChange={e => setAccent(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="b-bg">Цвет фона</label>
            <input id="b-bg" name="backgroundColor" type="color" value={background}
              onChange={e => setBackground(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="b-logo">Логотип (PNG, SVG, JPEG или WebP, до 300 КБ)</label>
          <input id="b-logo" name="logo" type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" onChange={onLogo} />
        </div>
        <div className="field">
          <label htmlFor="b-background">Фоновое изображение (PNG, JPEG или WebP, до 2 МБ)</label>
          <input id="b-background" name="background" type="file" accept="image/png,image/jpeg,image/webp"
            onChange={onBackground} />
        </div>
        <div className="field">
          <label htmlFor="b-virtual">Виртуальный фон камеры (PNG, JPEG или WebP, 1920×1080, до 2 МБ)</label>
          <input id="b-virtual" name="virtual" type="file" accept="image/png,image/jpeg,image/webp" onChange={onVirtual} />
        </div>
        <label className="row" style={{ gap: 8, marginBottom: 16 }}>
          <input name="virtualBackgroundDefault" type="checkbox" defaultChecked={props.virtualBackgroundDefault} />
          Включать виртуальный фон сотрудникам автоматически
        </label>
        <div className="field">
          <label htmlFor="b-url">Куда ведёт клик по логотипу</label>
          <input id="b-url" name="logoClickUrl" type="text" maxLength={300} defaultValue={props.logoClickUrl}
            placeholder="https://example.ru" />
        </div>
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Сохраняем…" : "Сохранить"}
        </button>
      </form>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Как увидят участники</h2>
        <div
          aria-label="Предпросмотр"
          style={{
            position: "relative",
            height: 220,
            borderRadius: 12,
            overflow: "hidden",
            backgroundColor: background,
            backgroundImage: backgroundImage ? `url(${backgroundImage})` : undefined,
            backgroundSize: "cover",
            backgroundPosition: "center",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- предпросмотр загруженного файла */}
          <img src={logoPreview ?? props.logoUrl} alt="Логотип"
            style={{ position: "absolute", top: 14, left: 14, maxHeight: 40, maxWidth: 160 }} />
          <span
            style={{
              position: "absolute",
              bottom: 16,
              left: "50%",
              transform: "translateX(-50%)",
              padding: "8px 18px",
              borderRadius: 8,
              background: accent,
              color: "#fff",
              fontSize: 14,
            }}
          >
            Войти во встречу
          </span>
        </div>
        <p className="muted" style={{ marginBottom: 0 }}>
          Логотип — в углу встречи, фон — на экране входа и вокруг видео, цвет — у кнопок.
        </p>
        {virtualImage ? (
          <>
            <h3>Виртуальный фон</h3>
            {/* eslint-disable-next-line @next/next/no-img-element -- предпросмотр загруженного файла */}
            <img src={virtualImage} alt="Виртуальный фон" style={{ width: "100%", borderRadius: 12, aspectRatio: "16 / 9", objectFit: "cover" }} />
            <p className="muted" style={{ marginBottom: 0 }}>
              Фон стоит первым в списке фонов во встречах компании. У вас и сотрудников команды он включается сам, если
              отмечено «автоматически»; каждый может выбрать другой фон или выключить его.
            </p>
          </>
        ) : null}
      </section>
    </div>
  );
}
