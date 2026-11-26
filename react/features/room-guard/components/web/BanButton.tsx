import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';

import { IconUserDeleted } from '../../../base/icons/svg';
import ContextMenuItem from '../../../base/ui/components/web/ContextMenuItem';
import { banParticipant } from '../../actions';

interface IProps {

    /**
     * The participant to ban.
     */
    participantID: string;
}

/**
 * Chusoft: participant menu item "Remove without return" (moderators).
 *
 * @returns {JSX.Element}
 */
const BanButton = ({ participantID }: IProps): JSX.Element => {
    const { t } = useTranslation();
    const dispatch = useDispatch();
    const onClick = useCallback(() => {
        // eslint-disable-next-line no-alert
        if (window.confirm(t('chusoftRoomGuard.banConfirm'))) {
            dispatch(banParticipant(participantID));
        }
    }, [ participantID ]);

    return (
        <ContextMenuItem
            accessibilityLabel = { t('chusoftRoomGuard.ban') }
            icon = { IconUserDeleted }
            onClick = { onClick }
            text = { t('chusoftRoomGuard.ban') } />
    );
};

export default BanButton;
