/**
 * The current speaker turn, stored in the room metadata.
 */
export interface ISpeakerTurn {

    /**
     * Speech duration, seconds.
     */
    durationSec: number;

    /**
     * When the turn ends, epoch milliseconds.
     */
    endsAt: number;

    /**
     * Endpoint id of the speaker.
     */
    id: string;

    /**
     * Display name of the speaker at the time the floor was given.
     */
    name: string;
}
