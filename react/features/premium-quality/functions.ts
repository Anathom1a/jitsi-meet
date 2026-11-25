import { IConfig } from '../base/config/configType';

import {
    NOISE_SUPPRESSION_PRO_FEATURE,
    PREMIUM_CAMERA_HEIGHT,
    PREMIUM_DESKTOP_FRAME_RATE,
    PREMIUM_QUALITY_FEATURE
} from './constants';

type JwtPayload = { context?: { features?: Record<string, unknown>; }; };

/**
 * Checks whether a JWT feature flag is set to true ("true" or true).
 *
 * @param {Object} jwtPayload - The decoded JWT payload.
 * @param {string} feature - The feature name.
 * @returns {boolean}
 */
function hasFeature(jwtPayload: JwtPayload | undefined, feature: string): boolean {
    const value = jwtPayload?.context?.features?.[feature];

    return value === true || value === 'true';
}

/**
 * Checks whether a decoded JWT payload grants premium video quality.
 *
 * @param {Object} jwtPayload - The decoded JWT payload.
 * @returns {boolean}
 */
export function hasPremiumQuality(jwtPayload?: JwtPayload): boolean {
    return hasFeature(jwtPayload, PREMIUM_QUALITY_FEATURE);
}

/**
 * Checks whether a decoded JWT payload grants DeepFilterNet noise suppression.
 *
 * @param {Object} jwtPayload - The decoded JWT payload.
 * @returns {boolean}
 */
export function hasNoiseSuppressionPro(jwtPayload?: JwtPayload): boolean {
    return hasFeature(jwtPayload, NOISE_SUPPRESSION_PRO_FEATURE);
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
