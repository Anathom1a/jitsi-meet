# DeepFilterNet3 для «Шумоподавления Pro»

Файлы раздаются из `libs/deepfilter/` (цель `deploy-deepfilter` в `Makefile`) и загружаются браузером,
только когда пользователь платного тарифа включает шумоподавление.

| Файл | Размер | SHA-256 |
|---|---|---|
| `df_bg.wasm` | 10 645 996 | `552ccd124d5585daf01572305cd94fcef2c41ca6d08b6fcfb411126b261bd9ce` |
| `DeepFilterNet3_onnx.tar.gz` | 7 983 136 | `c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616` |

## Происхождение

- Исходники и модель: https://github.com/Rikorose/DeepFilterNet, коммит
  `7b14b895fe7fc42cab72b4a4c1e49c982bd6404b`.
- Лицензия кода и весов модели: MIT или Apache-2.0 на выбор (`LICENSE-MIT`, `LICENSE-APACHE` рядом).
- `df_bg.wasm` собран из `libDF` (Rust → wasm32, SIMD, профиль `release-lto`) и обработан
  wasm-bindgen 0.2.92. Единственная правка исходников — модель не встраивается в `.wasm`
  (она передаётся отдельно).
- `DeepFilterNet3_onnx.tar.gz` — файл `models/` из того же коммита без изменений.

Пересобрать: `chusoft/scripts/build-deepfilter.ps1` (обновляет и этот каталог, и JS-обвязку в
`react/features/stream-effects/noise-suppression/deepfilter/`).

## Сервер

Для nginx стоит включить сжатие `application/wasm` (gzip уменьшает `df_bg.wasm` в 2–3 раза) и долгий
кэш для `libs/deepfilter/`: файлы меняются только при пересборке.

## Проверка (25.11.2026, Chromium, OfflineAudioContext, 10 с тестового сигнала)

- инициализация (компиляция wasm + загрузка модели в worklet): ~1,4 с;
- скорость: 0,44 от реального времени (запас ×2,3 на этой машине);
- шум в паузах: −30,8 → −70 дБ (подавление ~39 дБ), полезный сигнал: −15,7 → −16,1 дБ;
- если устройство не успевает (загрузка worklet > 80% два окна по 2 с), эффект сам переключается на RNNoise.