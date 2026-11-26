/* global config */
// Чусофт встреча: дополнения к config.js, которые docker-jitsi-meet
// подключает из ${CONFIG}/web/custom-config.js поверх сгенерированного конфига.

// Брендинг (цвета, логотип) без изменения кода.
// В комнате его отдаёт кабинет по имени комнаты (?conferenceFqn=…): брендинг компании владельца
// комнаты на тарифе «Бизнес» или стандартный брендинг Чусофт встречи.
// На главной комнаты нет — там статичный файл chusoft/branding/branding.json, который раздаёт nginx
// (dynamicBrandingUrl важнее brandingDataUrl).
config.brandingDataUrl = 'https://my.chusoft.ru/api/branding';
if (typeof window === 'undefined' || !window.location || !window.location.pathname.replace(/\//g, '')) {
    config.dynamicBrandingUrl = 'https://meet.chusoft.ru/static/chusoft-branding.json';
}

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
