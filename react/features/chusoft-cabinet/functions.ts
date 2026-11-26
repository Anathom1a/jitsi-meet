/**
 * Chusoft: the cabinet (my.chusoft.ru) opened inside the mobile app.
 */
export const CABINET_URL = 'https://my.chusoft.ru';

/**
 * Cabinet sections offered on the welcome screen.
 */
export const CABINET_SECTIONS = [
    { key: 'calendar', path: '/account/calendar' },
    { key: 'booking', path: '/account/booking' },
    { key: 'webinars', path: '/account/webinars' },
    { key: 'recordings', path: '/account/recordings' },
    { key: 'stats', path: '/account/stats' },
    { key: 'plans', path: '/account' }
] as const;

/**
 * Hosts whose links leave the app: messengers, app stores.
 */
const EXTERNAL_HOSTS = [ 't.me', 'telegram.me', 'max.ru', 'vk.me', 'vk.com', 'apps.rustore.ru' ];

/**
 * What to do with a link the cabinet wants to open.
 */
export type CabinetNavigation =
    | { action: 'load'; }
    | { action: 'meeting'; url: string; }
    | { action: 'external'; url: string; };

/**
 * Decides where a cabinet link goes:
 * - a meeting on the meeting server (including the organizer link with ?jwt=… and the webinar viewer link) — opens in
 *   the app's own conference;
 * - messengers, non-web schemes and downloads (signed storage links) — in the system;
 * - everything else (the cabinet, payment pages) — inside the cabinet screen.
 *
 * @param {string} url - The link.
 * @param {string} meetingServer - The meeting server, e.g. https://meet.chusoft.ru.
 * @returns {CabinetNavigation}
 */
export function classifyCabinetUrl(url: string, meetingServer: string): CabinetNavigation {
    let parsed: URL;
    let server: URL;

    try {
        parsed = new URL(url);
        server = new URL(meetingServer);
    } catch {
        return { action: 'load' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return parsed.protocol === 'about:' || parsed.protocol === 'data:' || parsed.protocol === 'blob:'
            ? { action: 'load' }
            : { action: 'external', url };
    }
    if (parsed.host === server.host) {
        const room = parsed.pathname.replace(/^\/+|\/+$/g, '');

        // Комната — один сегмент пути без точки (static/…, images/… и файлы остаются в WebView).
        return room && !room.includes('/') && !room.includes('.') ? { action: 'meeting', url } : { action: 'load' };
    }
    if (EXTERNAL_HOSTS.includes(parsed.hostname) || parsed.searchParams.has('X-Amz-Signature')) {
        return { action: 'external', url };
    }

    return { action: 'load' };
}
