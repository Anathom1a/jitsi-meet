// @ts-expect-error
import jwtDecode from 'jwt-decode';

import { updateConfig } from '../base/config/actions';
import { SET_JWT } from '../base/jwt/actionTypes';
import MiddlewareRegistry from '../base/redux/MiddlewareRegistry';

import { getPremiumQualityConfig, hasPremiumQuality } from './functions';
import logger from './logger';

/**
 * Chusoft: unlocks premium video quality (1080p camera, 30 fps screen sharing) when the
 * JWT of a paid plan is set. SET_JWT is dispatched after every SET_CONFIG, so the overrides
 * are in place before the local tracks are created and are reset with the next config load.
 *
 * @param {Store} store - The redux store.
 * @returns {Function}
 */
MiddlewareRegistry.register(({ dispatch, getState }) => next => action => {
    const result = next(action);

    if (action.type === SET_JWT) {
        const { jwt } = getState()['features/base/jwt'];
        let payload;

        try {
            payload = jwt ? jwtDecode(jwt) : undefined;
        } catch (error) {
            logger.warn('Could not decode the JWT', error);
        }

        if (hasPremiumQuality(payload)) {
            logger.info('Premium plan: enabling 1080p camera and 30 fps screen sharing');
            dispatch(updateConfig(getPremiumQualityConfig()));
        }
    }

    return result;
});
