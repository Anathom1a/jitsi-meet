// @ts-expect-error
import jwtDecode from 'jwt-decode';

import { IReduxState } from '../app/types';
import { Image } from '../virtual-background/constants';

import { COMPANY_BACKGROUND_ID, COMPANY_BACKGROUND_TOOLTIP } from './constants';

type JwtPayload = { context?: { chusoft_background?: { url?: unknown; }; }; };

let lastJwt: string | undefined;
let lastUrl: string | undefined;

/**
 * Returns the company virtual background URL from the JWT: chusoft-billing sets
 * {@code context.chusoft_background.url} for employees of a "Business" company which uploaded one.
 *
 * @param {string|undefined} jwt - The JWT.
 * @returns {string|undefined}
 */
export function getCompanyBackgroundUrl(jwt?: string): string | undefined {
    if (jwt !== lastJwt) {
        lastJwt = jwt;
        lastUrl = undefined;

        try {
            const url = jwt ? (jwtDecode(jwt) as JwtPayload)?.context?.chusoft_background?.url : undefined;

            lastUrl = typeof url === 'string' && url.startsWith('https://') ? url : undefined;
        } catch {
            // Not a JWT: no company background.
        }
    }

    return lastUrl;
}

/**
 * Returns the virtual backgrounds to offer: the company background of the employee first, then the room's branding
 * backgrounds (the room owner's company), then the default Jitsi backgrounds. Unlike upstream Jitsi, branding
 * backgrounds are added to the defaults instead of replacing them.
 *
 * @param {IReduxState} state - The redux state.
 * @param {Array<Image>} defaults - The default Jitsi backgrounds.
 * @returns {Array<Image>}
 */
export function getVirtualBackgroundImages(state: IReduxState, defaults: Array<Image>): Array<Image> {
    const url = getCompanyBackgroundUrl(state['features/base/jwt'].jwt);
    const company: Array<Image> = url ? [ {
        id: COMPANY_BACKGROUND_ID,
        src: url,
        tooltip: COMPANY_BACKGROUND_TOOLTIP
    } ] : [];
    const branding = state['features/dynamic-branding'].virtualBackgrounds.filter(image => image.src !== url);

    return [ ...company, ...branding, ...defaults ];
}
