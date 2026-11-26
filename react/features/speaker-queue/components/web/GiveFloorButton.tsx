import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';

import { IconMic } from '../../../base/icons/svg';
import ContextMenuItem from '../../../base/ui/components/web/ContextMenuItem';
import { giveFloor } from '../../actions';

interface IProps {

    /**
     * The participant to give the floor to.
     */
    participantID: string;
}

/**
 * Chusoft: participant menu item "Give the floor" (moderators).
 *
 * @returns {JSX.Element}
 */
const GiveFloorButton = ({ participantID }: IProps): JSX.Element => {
    const { t } = useTranslation();
    const dispatch = useDispatch();
    const onClick = useCallback(() => dispatch(giveFloor(participantID)), [ participantID ]);

    return (
        <ContextMenuItem
            accessibilityLabel = { t('chusoftSpeaker.giveTo') }
            icon = { IconMic }
            onClick = { onClick }
            text = { t('chusoftSpeaker.giveTo') } />
    );
};

export default GiveFloorButton;
