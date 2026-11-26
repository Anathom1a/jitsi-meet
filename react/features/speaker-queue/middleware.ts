import { IStore } from '../app/types';
import { CONFERENCE_LEFT, UPDATE_CONFERENCE_METADATA } from '../base/conference/actionTypes';
import { setAudioMuted } from '../base/media/actions';
import { raiseHand } from '../base/participants/actions';
import { getLocalParticipant, isLocalParticipantModerator } from '../base/participants/functions';
import MiddlewareRegistry from '../base/redux/MiddlewareRegistry';
import { showNotification } from '../notifications/actions';
import { NOTIFICATION_TIMEOUT_TYPE } from '../notifications/constants';

import { endFloor } from './actions';
import { getSpeakerTurn } from './functions';
import { ISpeakerTurn } from './types';

/**
 * The turn this client last reacted to and the timer that ends it.
 */
let current: ISpeakerTurn | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Handles a possibly new speaker turn.
 *
 * @param {Store} store - The redux store.
 * @param {ISpeakerTurn|undefined} turn - The active turn.
 * @returns {void}
 */
function _onTurnChanged(store: IStore, turn?: ISpeakerTurn) {
    const { dispatch, getState } = store;

    if (turn?.id === current?.id && turn?.endsAt === current?.endsAt) {
        return;
    }
    const localId = getLocalParticipant(getState())?.id;
    const wasSpeaking = Boolean(current) && current?.id === localId;
    const isSpeaking = Boolean(turn) && turn?.id === localId;

    if (timer) {
        clearTimeout(timer);
        timer = undefined;
    }

    if (isSpeaking && !wasSpeaking && turn) {
        dispatch(raiseHand(false));
        dispatch(setAudioMuted(false, true));
        dispatch(showNotification({
            titleKey: 'chusoftSpeaker.yourTurnTitle',
            descriptionKey: 'chusoftSpeaker.yourTurnDescription',
            descriptionArguments: { minutes: Math.max(1, Math.round(turn.durationSec / 60)) }
        }, NOTIFICATION_TIMEOUT_TYPE.MEDIUM));
    } else if (wasSpeaking && !isSpeaking) {
        dispatch(setAudioMuted(true));
        dispatch(showNotification({ titleKey: 'chusoftSpeaker.timeUpTitle' }, NOTIFICATION_TIMEOUT_TYPE.SHORT));
    }
    current = turn;

    if (turn) {
        timer = setTimeout(() => {
            timer = undefined;
            if (isLocalParticipantModerator(getState())) {
                dispatch(endFloor());
            }

            // The time is up even if the metadata has not been updated yet (e.g. the moderator left).
            _onTurnChanged(store, undefined);
        }, Math.max(0, turn.endsAt - Date.now()));
    }
}

/**
 * Chusoft: reacts to the speaker turn in the room metadata.
 * - The speaker's own client lowers the hand and unmutes (the participant asked for the floor), then mutes when the
 *   time is up or the moderator ends the turn early.
 * - A moderator's client clears the expired turn so the timer disappears for everybody.
 *
 * @param {Store} store - The redux store.
 * @returns {Function}
 */
MiddlewareRegistry.register(store => next => action => {
    const result = next(action);

    if (action.type === UPDATE_CONFERENCE_METADATA) {
        _onTurnChanged(store, getSpeakerTurn(store.getState()));
    } else if (action.type === CONFERENCE_LEFT) {
        current = undefined;
        if (timer) {
            clearTimeout(timer);
            timer = undefined;
        }
    }

    return result;
});
