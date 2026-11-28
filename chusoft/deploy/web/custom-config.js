/* global config */
// Чусофт встреча: дополнения к config.js, которые docker-jitsi-meet
// подключает из ${CONFIG}/web/custom-config.js поверх сгенерированного конфига.

// Брендинг (цвета, логотип, фон, фирменный виртуальный фон) без изменения кода.
// Jitsi запрашивает его с параметром ?conferenceFqn=<комната>. Адрес — на этом же домене:
// nginx сервера chusoft.ru пересылает /chusoft-branding в кабинет (remit-platform,
// /api/v1/meet/branding), а картинки — по /chusoft-files/. Свой домен нужен, чтобы
// фирменный фон камеры загружался без CORS. Кабинет отвечает брендингом компании владельца
// комнаты на тарифе «Бизнес» или стандартным брендингом Чусофт встречи.
config.brandingDataUrl = '/chusoft-branding';

// Кнопки записи, трансляций и транскрипции видят только те, кому их разрешает
// JWT (context.features), то есть платные тарифы.
config.enableFeaturesBasedOnToken = true;

config.defaultLanguage = 'ru';
config.disableThirdPartyRequests = true;
config.analytics = { disabled: true };
config.deeplinking = { disabled: true };
config.legalUrls = {
    helpCentre: 'https://chusoft.ru/meet/help',
    privacy: 'https://chusoft.ru/dokumenty/politika',
    terms: 'https://chusoft.ru/dokumenty/oferta'
};

// Режим вебинара: зритель, которого ведущий пустил выступить, сразу включает микрофон
// (камеру — по желанию сам). Счётчик зрителей видят все.
config.visitors = {
    enableMediaOnPromote: {
        audio: true,
        video: false
    }
};

// Запись, трансляции и субтитры. Сами функции ВЫКЛЮЧЕНЫ: их включают ENABLE_RECORDING / ENABLE_LIVESTREAMING /
// ENABLE_TRANSCRIPTIONS в .env и MEET_SERVER_FEATURES в кабинете, когда подняты серверы Jibri и Jigasi + Vosk
// (README «Запись, трансляции, субтитры и ИИ-конспект»). Здесь только настройки на случай включения.

// Участники видят предупреждение о записи и соглашаются с ней (п. 5.3.5 оферты).
config.recordings = Object.assign(config.recordings || {}, {
    requireConsent: true,
    consentLearnMoreLink: 'https://chusoft.ru/dokumenty/politika'
});

// Трансляции в VK Видео и RuTube: Jibri принимает полный адрес rtmp(s)://сервер/приложение/ключ
// (адрес не на YouTube передаётся как есть). Включённость задаёт ENABLE_LIVESTREAMING, её не трогаем.
if (config.liveStreaming) {
    Object.assign(config.liveStreaming, {
        validatorRegExpString: '^rtmps?://\\S+$',
        helpLink: 'https://chusoft.ru/meet/help/translyacii',
        termsLink: 'https://chusoft.ru/dokumenty/oferta',
        dataPrivacyLink: 'https://chusoft.ru/dokumenty/politika'
    });
}

// Живые субтитры на русском (Vosk). Включённость задаёт ENABLE_TRANSCRIPTIONS, её не трогаем.
if (config.transcription) {
    Object.assign(config.transcription, {
        preferredLanguage: 'ru-RU',
        useAppLanguage: false,
        translationLanguages: [],
        translationLanguagesHead: []
    });
}

// Совместная работа: доска (Excalidraw), опросы и сессионные залы доступны на всех тарифах.
// Опросы и сессионные залы docker-jitsi-meet включает сам (DISABLE_POLLS=0, ENABLE_BREAKOUT_ROOMS=1),
// доску — WHITEBOARD_COLLAB_SERVER_URL_BASE и сервис whiteboard.yml (README «Доска, опросы и сессионные залы»).
if (config.whiteboard && config.whiteboard.enabled) {
    // Больше 25 человек на одной доске заметно тормозят у участников.
    config.whiteboard.userLimit = 25;
    config.whiteboard.limitUrl = 'https://chusoft.ru/meet/help/doska';
}

// Ссылки «открыть в приложении» выключены (deeplinking.disabled выше), но если их включат,
// показывать надо наше приложение, а не стандартное приложение Jitsi.
config.deeplinking = Object.assign(config.deeplinking || {}, {
    android: {
        appName: 'Чусофт встреча',
        appScheme: 'ru.chusoft.vstrecha',
        appPackage: 'ru.chusoft.vstrecha',
        downloadLink: 'https://chusoft.ru/vstrecha'
    },
    ios: {
        appName: 'Чусофт встреча',
        appScheme: 'ru.chusoft.vstrecha',
        downloadLink: 'https://chusoft.ru/vstrecha'
    },
    desktop: {
        appName: 'Чусофт встреча',
        appScheme: 'ru.chusoft.vstrecha',
        download: {
            windows: 'https://chusoft.ru/vstrecha',
            macos: 'https://chusoft.ru/vstrecha',
            linux: 'https://chusoft.ru/vstrecha'
        }
    }
});
