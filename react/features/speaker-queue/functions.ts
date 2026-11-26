import { IReduxState } from '../app/types';

import { SPEAKER_METADATA_KEY } from './constants';
import { ISpeakerTurn } from './types';

/**
 * Returns the active speaker turn from the room metadata, if any.
 *
 * @param {IReduxState} state - The redux state.
 * @param {number} now - Current time, epoch milliseconds.
 * @returns {ISpeakerTurn|undefined}
 */
export function getSpeakerTurn(state: IReduxState, now = Date.now()): ISpeakerTurn | undefined {
    const metadata = state['features/base/conference'].metadata as Record<string, unknown> | undefined;
    const turn = metadata?.[SPEAKER_METADATA_KEY] as Partial<ISpeakerTurn> | undefined;

    if (!turn || typeof turn.id !== 'string' || !turn.id || typeof turn.endsAt !== 'number' || turn.endsAt <= now) {
        return undefined;
    }

    return {
        durationSec: Number(turn.durationSec) || 0,
        endsAt: turn.endsAt,
        id: turn.id,
        name: typeof turn.name === 'string' ? turn.name : ''
    };
}

/**
 * Seconds left in the turn.
 *
 * @param {ISpeakerTurn} turn - The turn.
 * @param {number} now - Current time, epoch milliseconds.
 * @returns {number}
 */
export function remainingSeconds(turn: ISpeakerTurn, now = Date.now()): number {
    return Math.max(0, Math.ceil((turn.endsAt - now) / 1000));
}

/**
 * Formats seconds as m:ss.
 *
 * @param {number} seconds - Seconds.
 * @returns {string}
 */
export function formatSeconds(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
