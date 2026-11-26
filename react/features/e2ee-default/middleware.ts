import { IStore } from '../app/types';
import { CONFERENCE_JOINED, CONFERENCE_LEFT } from '../base/conference/actionTypes';
import { PARTICIPANT_JOINED } from '../base/participants/actionTypes';
import MiddlewareRegistry from '../base/redux/MiddlewareRegistry';
import { TOGGLE_E2EE } from '../e2ee/actionTypes';
import { toggleE2EE } from '../e2ee/actions';
import { doesEveryoneSupportE2EE } from '../e2ee/functions';
import { showNotification } from '../notifications/actions';
import { NOTIFICATION_TIMEOUT_TYPE } from '../notifications/constants';

import { E2EE_SUPPORT_CHECK_DELAY_MS } from './constants';
import { shouldEnableE2EEByDefault } from './functions';
import logger from './logger';

/**
 * Whether E2EE is on because this module turned it on (and nobody has turned it off since).
 */
let autoEnabled = false;

/**
 * Chusoft: turns end-to-end encryption on when the organizer of a "Business" plan joins. The other participants
 * follow automatically (they receive the e2ee.enabled participant property), including those who join later.
 * The organizer can still turn E2EE off in the security options, e.g. to record the meeting.
 *
 * If somebody joins whose client cannot decrypt media (an old mobile app, an unsupported browser), the automatic
 * E2EE is turned off so that everybody can see and hear each other, and the organizer is notified.
 *
 * @param {Store} store - The redux store.
 * @returns {Function}
 */
MiddlewareRegistry.register(store => next => action => {
    const { dispatch, getState } = store;

    // Somebody turned E2EE off by hand: respect it. (Turning it on again also arrives here every time a participant
    // starts encrypting, so it does not reset the flag.)
    if (action.type === TOGGLE_E2EE && !action.enabled && !action.chusoftAuto) {
        autoEnabled = false;
    }

    const result = next(action);

    switch (action.type) {
    case CONFERENCE_JOINED:
        if (shouldEnableE2EEByDefault(getState())) {
            logger.info('Business plan: enabling end-to-end encryption by default');
            autoEnabled = true;
            dispatch({
                ...toggleE2EE(true),
                chusoftAuto: true
            });
        }
        break;

    case CONFERENCE_LEFT:
        autoEnabled = false;
        break;

    case PARTICIPANT_JOINED:
        if (autoEnabled && !action.participant?.local) {
            // The participant's E2EE support arrives as a presence property shortly after joining.
            setTimeout(() => _checkEveryoneSupportsE2EE(store), E2EE_SUPPORT_CHECK_DELAY_MS);
        }
        break;
    }

    return result;
});

/**
 * Turns the automatic E2EE off when a participant cannot decrypt media.
 *
 * @param {Store} store - The redux store.
 * @returns {void}
 */
function _checkEveryoneSupportsE2EE({ dispatch, getState }: IStore) {
    const state = getState();

    if (!autoEnabled || !state['features/e2ee'].enabled || doesEveryoneSupportE2EE(state)) {
        return;
    }

    logger.info('A participant does not support E2EE: disabling the automatic end-to-end encryption');
    autoEnabled = false;
    dispatch({
        ...toggleE2EE(false),
        chusoftAuto: true
    });
    dispatch(showNotification({
        titleKey: 'e2ee.autoDisabledTitle',
        descriptionKey: 'e2ee.autoDisabledDescription'
    }, NOTIFICATION_TIMEOUT_TYPE.LONG));
}
