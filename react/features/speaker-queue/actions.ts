import { IStore } from '../app/types';
import { approveParticipantAudio } from '../av-moderation/actions';
import { MEDIA_TYPE } from '../av-moderation/constants';
import { isEnabledFromState } from '../av-moderation/functions';
import { getCurrentConference } from '../base/conference/functions';
import { getParticipantDisplayName, isLocalParticipantModerator } from '../base/participants/functions';

import { DEFAULT_SPEECH_SECONDS, EXTEND_SECONDS, SPEAKER_METADATA_KEY } from './constants';
import { getSpeakerTurn } from './functions';
import logger from './logger';

/**
 * Writes the speaker turn to the room metadata (moderators only; the server rejects others).
 *
 * @param {Function} getState - The redux getState.
 * @param {Object} value - The turn, or an empty turn to end it.
 * @returns {void}
 */
function writeTurn(getState: IStore['getState'], value: Object) {
    const conference = getCurrentConference(getState());

    if (!conference || !isLocalParticipantModerator(getState())) {
        return;
    }
    try {
        conference.getMetadataHandler().setMetadata(SPEAKER_METADATA_KEY, value);
    } catch (error) {
        logger.warn('Could not update the speaker turn', error);
    }
}

/**
 * Gives the floor to a participant for a number of seconds: everybody sees the timer, the speaker's client
 * lowers the hand and unmutes the microphone, and mutes it when the time is up.
 *
 * @param {string} participantId - The participant id.
 * @param {number} durationSec - Speech duration, seconds.
 * @returns {Function}
 */
export function giveFloor(participantId: string, durationSec = DEFAULT_SPEECH_SECONDS) {
    return (dispatch: IStore['dispatch'], getState: IStore['getState']) => {
        const state = getState();

        // With audio moderation on, the speaker also needs the moderator's permission to unmute.
        if (isEnabledFromState(MEDIA_TYPE.AUDIO, state)) {
            dispatch(approveParticipantAudio(participantId));
        }
        writeTurn(getState, {
            durationSec,
            endsAt: Date.now() + (durationSec * 1000),
            id: participantId,
            name: getParticipantDisplayName(state, participantId)
        });
    };
}

/**
 * Adds a minute to the current turn.
 *
 * @returns {Function}
 */
export function extendFloor() {
    return (_dispatch: IStore['dispatch'], getState: IStore['getState']) => {
        const turn = getSpeakerTurn(getState());

        if (turn) {
            writeTurn(getState, {
                ...turn,
                durationSec: turn.durationSec + EXTEND_SECONDS,
                endsAt: turn.endsAt + (EXTEND_SECONDS * 1000)
            });
        }
    };
}

/**
 * Ends the current turn.
 *
 * @returns {Function}
 */
export function endFloor() {
    return (_dispatch: IStore['dispatch'], getState: IStore['getState']) => {
        writeTurn(getState, { durationSec: 0, endsAt: 0, id: '', name: '' });
    };
}
