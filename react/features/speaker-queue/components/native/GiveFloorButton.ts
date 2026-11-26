import { connect } from 'react-redux';

import { IReduxState } from '../../../app/types';
import { translate } from '../../../base/i18n/functions';
import { IconMic } from '../../../base/icons/svg';
import { isLocalParticipantModerator } from '../../../base/participants/functions';
import AbstractButton, { IProps as AbstractButtonProps } from '../../../base/toolbox/components/AbstractButton';
import { giveFloor } from '../../actions';

interface IProps extends AbstractButtonProps {

    /**
     * The participant to give the floor to.
     */
    participantID: string;
}

/**
 * Chusoft: "Give the floor (2 min)" in the remote participant menu (React Native).
 */
class GiveFloorButton extends AbstractButton<IProps> {
    override accessibilityLabel = 'chusoftSpeaker.giveTo';
    override icon = IconMic;
    override label = 'chusoftSpeaker.giveTo';

    /**
     * Handles clicking / pressing the button.
     *
     * @returns {void}
     */
    override _handleClick() {
        const { dispatch, participantID } = this.props;

        dispatch(giveFloor(participantID));
    }
}

/**
 * Maps part of the Redux state to the props of this component.
 *
 * @param {Object} state - The Redux state.
 * @returns {Object}
 */
function _mapStateToProps(state: IReduxState) {
    return {
        visible: isLocalParticipantModerator(state)
    };
}

export default translate(connect(_mapStateToProps)(GiveFloorButton));
