import { IReduxState } from '../app/types';

/**
 * Chusoft: room metadata keys handled by mod_chusoft_room_guard (Prosody).
 */
export const LOCKED_METADATA_KEY = 'chusoftLocked';
export const BANS_METADATA_KEY = 'chusoftBans';

/**
 * Returns the room metadata as a plain record.
 *
 * @param {IReduxState} state - The redux state.
 * @returns {Object}
 */
function metadataOf(state: IReduxState): Record<string, unknown> {
    return (state['features/base/conference'].metadata ?? {}) as Record<string, unknown>;
}

/**
 * Whether the moderator closed the room to new participants.
 *
 * @param {IReduxState} state - The redux state.
 * @returns {boolean}
 */
export function isRoomLocked(state: IReduxState): boolean {
    return metadataOf(state)[LOCKED_METADATA_KEY] === true;
}

/**
 * Endpoint ids banned from the room.
 *
 * @param {IReduxState} state - The redux state.
 * @returns {Array<string>}
 */
export function getBannedEndpoints(state: IReduxState): string[] {
    const bans = metadataOf(state)[BANS_METADATA_KEY];

    return Array.isArray(bans) ? bans.filter((id): id is string => typeof id === 'string') : [];
}
