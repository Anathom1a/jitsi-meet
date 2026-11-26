import { IStore } from '../app/types';
import { getCurrentConference } from '../base/conference/functions';
import { getParticipantDisplayName, isLocalParticipantModerator } from '../base/participants/functions';
import { showNotification } from '../notifications/actions';
import { NOTIFICATION_TIMEOUT_TYPE } from '../notifications/constants';

import { BANS_METADATA_KEY, LOCKED_METADATA_KEY, getBannedEndpoints } from './functions';

/**
 * Writes a room metadata key (moderators only; the server rejects others).
 *
 * @param {Function} getState - The redux getState.
 * @param {string} key - The key.
 * @param {unknown} value - The value.
 * @returns {boolean}
 */
function setMetadata(getState: IStore['getState'], key: string, value: unknown): boolean {
    const conference = getCurrentConference(getState());

    if (!conference || !isLocalParticipantModerator(getState())) {
        return false;
    }
    conference.getMetadataHandler().setMetadata(key, value);

    return true;
}

/**
 * Chusoft: closes or opens the room to new participants (mod_chusoft_room_guard enforces it). People who were in the
 * meeting can still reconnect.
 *
 * @param {boolean} locked - Whether to close the room.
 * @returns {Function}
 */
export function setRoomLocked(locked: boolean) {
    return (_dispatch: IStore['dispatch'], getState: IStore['getState']) => {
        setMetadata(getState, LOCKED_METADATA_KEY, locked);
    };
}

/**
 * Chusoft: removes a participant so that they cannot come back with the same link: the server kicks them and
 * remembers their account and browser.
 *
 * @param {string} participantId - The participant.
 * @returns {Function}
 */
export function banParticipant(participantId: string) {
    return (dispatch: IStore['dispatch'], getState: IStore['getState']) => {
        const state = getState();
        const name = getParticipantDisplayName(state, participantId);
        const bans = getBannedEndpoints(state);

        if (bans.includes(participantId) || !setMetadata(getState, BANS_METADATA_KEY, [ ...bans, participantId ].slice(-200))) {
            return;
        }
        dispatch(showNotification({
            titleKey: 'chusoftRoomGuard.bannedTitle',
            descriptionKey: 'chusoftRoomGuard.bannedDescription',
            descriptionArguments: { name }
        }, NOTIFICATION_TIMEOUT_TYPE.MEDIUM));
    };
}
