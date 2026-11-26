import { CONFERENCE_LEFT, UPDATE_CONFERENCE_METADATA } from '../base/conference/actionTypes';
import MiddlewareRegistry from '../base/redux/MiddlewareRegistry';
import { showNotification } from '../notifications/actions';
import { NOTIFICATION_TIMEOUT_TYPE } from '../notifications/constants';

import { isRoomLocked } from './functions';

/**
 * Last known lock state, to notify only on changes (undefined — not known yet, e.g. right after joining).
 */
let lastLocked: boolean | undefined;

/**
 * Chusoft: tells everybody when the moderator closes or opens the room.
 *
 * @param {Store} store - The redux store.
 * @returns {Function}
 */
MiddlewareRegistry.register(({ dispatch, getState }) => next => action => {
    const result = next(action);

    if (action.type === UPDATE_CONFERENCE_METADATA && action.metadata) {
        const locked = isRoomLocked(getState());

        if (lastLocked !== undefined && locked !== lastLocked) {
            dispatch(showNotification({
                titleKey: locked ? 'chusoftRoomGuard.lockedTitle' : 'chusoftRoomGuard.unlockedTitle',
                descriptionKey: locked ? 'chusoftRoomGuard.lockedDescription' : undefined
            }, NOTIFICATION_TIMEOUT_TYPE.MEDIUM));
        }
        lastLocked = locked;
    } else if (action.type === CONFERENCE_LEFT) {
        lastLocked = undefined;
    }

    return result;
});
