# Мобильные приложения: сборка и публикация в RuStore

Приложение собирается из React Native-части этого форка (`android/`, `ios/`). Ребрендинг уже сделан:

| | Android | iOS |
|---|---|---|
| Идентификатор | `ru.chusoft.vstrecha` (отладочная сборка — `ru.chusoft.vstrecha.debug`) | `ru.chusoft.vstrecha`, расширение демонстрации экрана — `ru.chusoft.vstrecha.broadcast.extension` |
| Название | «Чусофт встреча» | «Чусофт встреча» |
| Сервер по умолчанию | `https://meet.chusoft.ru` (`react/features/base/settings/constants.ts`) | то же |
| Ссылки на встречи | App Links `https://meet.chusoft.ru/*`, схема `ru.chusoft.vstrecha:` | Universal Links `applinks:meet.chusoft.ru`, та же схема |
| Иконка | адаптивная векторная (`res/drawable/ic_launcher_*.xml`) | `Images.xcassets` (рисует `chusoft/scripts/render-app-icons.ps1`) |
| Сервисы Google | выключены по умолчанию (`LIBRE_BUILD=true`): нет Firebase и входа через Google | — |

Java-пакет кода (`namespace org.jitsi.meet`) не менялся: на идентификатор в магазине он не влияет.
Иконки временные, как и логотип: при смене логотипа поправьте путь в `render-app-icons.ps1` и
`res/drawable/ic_launcher_foreground.xml`.

## Android: сборка

Нужны JDK 17, Android SDK (API 35, Build-Tools, NDK и CMake из Android Studio) и Node.js. На машине,
где делался ребрендинг, этого окружения не было, поэтому **первая сборка ещё не проверялась**.

1. Ключ подписи. Создайте один раз и храните вне репозитория. Если ключ потерять, выпустить обновление
   приложения будет нельзя.

   ```bash
   keytool -genkeypair -v -keystore chusoft-release.jks -alias chusoft -keyalg RSA -keysize 4096 -validity 10000
   ```

   `android/keystore.properties` (файл в `.gitignore`):

   ```properties
   storeFile=../chusoft-release.jks
   storePassword=...
   keyAlias=chusoft
   keyPassword=...
   ```

   Путь `storeFile` указывается относительно каталога `android/`.
2. Сборка:

   ```bash
   npm install
   cd android
   ./gradlew assembleRelease   # APK: app/build/outputs/apk/release/app-release.apk
   ./gradlew bundleRelease     # AAB: app/build/outputs/bundle/release/app-release.aab
   ```

   RuStore принимает APK и AAB. Номер версии берётся из `appVersion` в `android/gradle.properties`,
   `versionCode` растёт автоматически по времени сборки.
3. Проверить на телефоне:
   - вход по ссылке из кабинета;
   - звонок вдвоём и втроём;
   - демонстрация экрана и «картинка в картинке»;
   - открытие ссылки `https://meet.chusoft.ru/<комната>` из мессенджера.

## Ссылки на встречи открываются в приложении

Android проверяет файл `https://meet.chusoft.ru/.well-known/assetlinks.json`. Шаблон лежит в
`chusoft/deploy/web/assetlinks.json`, в него нужно подставить SHA-256 сертификата ключа подписи:

```bash
keytool -list -v -keystore chusoft-release.jks -alias chusoft | grep SHA256
```

Если RuStore переподписывает приложение своим ключом, добавьте в `sha256_cert_fingerprints` и его отпечаток
из консоли разработчика. Файл должен отдаваться с типом `application/json`, без перенаправлений.

Вход организатора работает так: приложение открывает `TOKEN_AUTH_URL` (вход в кабинет), кабинет
перенаправляет на `https://meet.chusoft.ru/<комната>?jwt=…`, и благодаря App Links ссылка возвращается в
приложение. Это нужно проверить на телефоне после публикации `assetlinks.json`.

## Публикация в RuStore

1. Зарегистрируйтесь в консоли разработчика RuStore (`console.rustore.ru`) через VK ID. Самозанятому
   подходит аккаунт физического лица или ИП. Актуальные требования к проверке разработчика смотрите
   в консоли.
2. Создайте приложение с пакетом `ru.chusoft.vstrecha` и загрузите подписанный APK или AAB.
3. Карточка приложения:
   - иконка 512×512: `chusoft/branding/store/icon-512.png`;
   - скриншоты: снять на телефоне главный экран, встречу, демонстрацию экрана и чат;
   - политика конфиденциальности: `https://chusoft.ru/dokumenty/politika`;
   - категория: «Бизнес» или «Общение»;
   - возрастной рейтинг: по анкете в консоли.
4. Тексты (черновик):
   - **Краткое описание**: Видеовстречи для работы и учёбы: гости входят по ссылке без регистрации.
   - **Полное описание**: Чусофт встреча — российский сервис видеовстреч. Создайте встречу в кабинете и
     отправьте ссылку: участники подключаются с телефона или из браузера. Демонстрация экрана, чат,
     поднятая рука, зал ожидания и пароль на встречу. На платных тарифах доступны встречи без ограничения
     по времени, до 200 участников, видео Full HD, шумоподавление на нейросети, постоянная комната,
     вебинары и брендинг компании. Серверы находятся в России.
5. После модерации добавьте ссылку на RuStore на сайт и в кабинет. На мобильной веб-странице встречи можно
   предлагать открыть приложение: блок `deeplinking` в `custom-config.js` сейчас выключен, включить с
   `android.downloadLink` на RuStore и `appScheme: 'ru.chusoft.vstrecha'`.

## Google Play и App Store

- **Google Play.** Можно использовать ту же сборку (с `LIBRE_BUILD=false` и `google-services.json`, если нужен
  Firebase). Нужны аккаунт разработчика и закрытое тестирование по правилам Google Play.
- **App Store.** Нужны Mac с Xcode, аккаунт Apple Developer и своя команда в Xcode: `DEVELOPMENT_TEAM` в проекте
  очищен. Для Universal Links нужен файл `https://meet.chusoft.ru/.well-known/apple-app-site-association` с
  `<TEAM_ID>.ru.chusoft.vstrecha`. App Group (`group.ru.chusoft.vstrecha.appgroup`) нужно зарегистрировать в
  аккаунте Apple. Сборка iOS здесь не проверялась.
