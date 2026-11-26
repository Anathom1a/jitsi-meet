/**
 * Chusoft: key of the room metadata (mod_room_metadata_component) which holds the current speaker turn.
 * Only moderators can write room metadata, every participant (including late joiners) receives it.
 */
export const SPEAKER_METADATA_KEY = 'chusoftSpeaker';

/**
 * Speech durations offered to the moderator, seconds.
 */
export const SPEECH_DURATIONS = [ 60, 120, 180, 300 ];

/**
 * Default speech duration, seconds.
 */
export const DEFAULT_SPEECH_SECONDS = 120;

/**
 * How much "+ minute" adds, seconds.
 */
export const EXTEND_SECONDS = 60;
