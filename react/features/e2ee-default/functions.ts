import { IReduxState } from '../app/types';
import { isJwtFeatureEnabled } from '../base/jwt/functions';
import { getLocalParticipant } from '../base/participants/functions';
import { ParticipantFeaturesKey } from '../base/participants/types';
import { isMaxModeReached } from '../e2ee/functions';
import { iAmVisitor } from '../visitors/functions';

import { E2EE_DEFAULT_FEATURE, WEBINAR_ROOM_PREFIX } from './constants';

/**
 * Checks whether end-to-end encryption should be turned on automatically after joining:
 * the organizer's plan grants it, E2EE is supported by everybody and the meeting is not a webinar
 * and not too large for E2EE.
 *
 * @param {IReduxState} state - The redux state.
 * @returns {boolean}
 */
export function shouldEnableE2EEByDefault(state: IReduxState): boolean {
    const { room, e2eeSupported } = state['features/base/conference'];
    const { e2ee = {} } = state['features/base/config'];

    if (!e2eeSupported || e2ee.disabled || e2ee.externallyManagedKey || iAmVisitor(state)) {
        return false;
    }

    if (room?.toLowerCase().startsWith(WEBINAR_ROOM_PREFIX) || isMaxModeReached(state)) {
        return false;
    }

    if (!getLocalParticipant(state)) {
        return false;
    }

    return isJwtFeatureEnabled(state, E2EE_DEFAULT_FEATURE as ParticipantFeaturesKey, false);
}
