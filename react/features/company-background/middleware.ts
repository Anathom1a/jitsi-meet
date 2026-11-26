import { SET_JWT } from '../base/jwt/actionTypes';
import MiddlewareRegistry from '../base/redux/MiddlewareRegistry';
import { backgroundEnabled, setVirtualBackground } from '../virtual-background/actions';
import { VIRTUAL_BACKGROUND_TYPE } from '../virtual-background/constants';

import { COMPANY_BACKGROUND_ID } from './constants';
import { getCompanyBackgroundUrl } from './functions';
import logger from './logger';

/**
 * Chusoft: switches the company virtual background on for employees of a "Business" company. SET_JWT is dispatched
 * before the local tracks are created, and the tracks pick up the (persisted) virtual background state.
 *
 * The background is applied only while the employee has not chosen another background or turned it off: the choice
 * is persisted in local storage, so it is respected in the following meetings. When the company uploads a new image,
 * it replaces the previous company background.
 *
 * @param {Store} store - The redux store.
 * @returns {Function}
 */
MiddlewareRegistry.register(({ dispatch, getState }) => next => action => {
    const result = next(action);

    if (action.type === SET_JWT) {
        const url = getCompanyBackgroundUrl(getState()['features/base/jwt'].jwt);
        const { selectedThumbnail, virtualSource } = getState()['features/virtual-background'];
        const untouched = !selectedThumbnail || selectedThumbnail === COMPANY_BACKGROUND_ID;

        if (url && untouched && (selectedThumbnail !== COMPANY_BACKGROUND_ID || virtualSource !== url)) {
            logger.info('Applying the company virtual background');
            dispatch(setVirtualBackground({
                backgroundType: VIRTUAL_BACKGROUND_TYPE.IMAGE,
                selectedThumbnail: COMPANY_BACKGROUND_ID,
                virtualSource: url
            }));
            dispatch(backgroundEnabled(true));
        }
    }

    return result;
});
