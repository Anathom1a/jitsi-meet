import { Alert } from 'react-native';
import { connect } from 'react-redux';

import { IReduxState } from '../../../app/types';
import { translate } from '../../../base/i18n/functions';
import { IconUserDeleted } from '../../../base/icons/svg';
import { isLocalParticipantModerator } from '../../../base/participants/functions';
import AbstractButton, { IProps as AbstractButtonProps } from '../../../base/toolbox/components/AbstractButton';
import { banParticipant } from '../../actions';

interface IProps extends AbstractButtonProps {

    /**
     * The participant to ban.
     */
    participantID: string;
}

/**
 * Chusoft: "Remove without return" in the remote participant menu (React Native).
 */
class BanButton extends AbstractButton<IProps> {
    override accessibilityLabel = 'chusoftRoomGuard.ban';
    override icon = IconUserDeleted;
    override label = 'chusoftRoomGuard.ban';

    /**
     * Asks for confirmation and bans the participant.
     *
     * @returns {void}
     */
    override _handleClick() {
        const { dispatch, participantID, t } = this.props;

        Alert.alert(t('chusoftRoomGuard.ban'), t('chusoftRoomGuard.banConfirm'), [
            { text: t('dialog.Cancel'), style: 'cancel' },
            { text: t('chusoftRoomGuard.ban'), style: 'destructive', onPress: () => dispatch(banParticipant(participantID)) }
        ]);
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

export default translate(connect(_mapStateToProps)(BanButton));
