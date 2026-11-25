import { IConfig } from '../base/config/configType';

import { PREMIUM_CAMERA_HEIGHT, PREMIUM_DESKTOP_FRAME_RATE, PREMIUM_QUALITY_FEATURE } from './constants';

/**
 * Checks whether a decoded JWT payload grants premium video quality.
 *
 * @param {Object} jwtPayload - The decoded JWT payload.
 * @returns {boolean}
 */
export function hasPremiumQuality(jwtPayload?: { context?: { features?: Record<string, unknown>; }; }): boolean {
    const value = jwtPayload?.context?.features?.[PREMIUM_QUALITY_FEATURE];

    return value === true || value === 'true';
}

/**
 * Returns the config overrides for premium video quality: 1080p camera capture
 * and up to 30 fps screen sharing.
 *
 * @returns {IConfig}
 */
export function getPremiumQualityConfig(): IConfig {
    return {
        constraints: {
            video: {
                height: {
                    ideal: PREMIUM_CAMERA_HEIGHT,
                    max: PREMIUM_CAMERA_HEIGHT,
                    min: 240
                }
            }
        },
        desktopSharingFrameRate: { ...PREMIUM_DESKTOP_FRAME_RATE },
        resolution: PREMIUM_CAMERA_HEIGHT
    };
}
