import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TextStyle, TouchableOpacity, View, ViewStyle } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';

import { IReduxState } from '../../../app/types';
import {
    getParticipantDisplayName,
    getRaiseHandsQueue,
    isLocalParticipantModerator
} from '../../../base/participants/functions';
import BaseTheme from '../../../base/ui/components/BaseTheme.native';
import { endFloor, extendFloor, giveFloor } from '../../actions';
import { DEFAULT_SPEECH_SECONDS } from '../../constants';
import { formatSeconds, getSpeakerTurn, remainingSeconds } from '../../functions';

const styles = {
    container: {
        alignItems: 'center',
        alignSelf: 'center',
        backgroundColor: BaseTheme.palette.ui02,
        borderRadius: BaseTheme.shape.borderRadius,
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        marginTop: BaseTheme.spacing[2],
        paddingHorizontal: BaseTheme.spacing[3],
        paddingVertical: BaseTheme.spacing[2]
    } as ViewStyle,
    text: {
        color: BaseTheme.palette.text01,
        fontSize: 15,
        marginRight: BaseTheme.spacing[2]
    } as TextStyle,
    time: {
        color: BaseTheme.palette.text01,
        fontSize: 15,
        fontVariant: [ 'tabular-nums' ],
        fontWeight: '600',
        marginRight: BaseTheme.spacing[2]
    } as TextStyle,
    warning: {
        color: BaseTheme.palette.warning01
    } as TextStyle,
    button: {
        borderColor: BaseTheme.palette.ui04,
        borderRadius: BaseTheme.shape.borderRadius,
        borderWidth: 1,
        marginLeft: BaseTheme.spacing[1],
        paddingHorizontal: BaseTheme.spacing[2],
        paddingVertical: 4
    } as ViewStyle,
    buttonText: {
        color: BaseTheme.palette.text01,
        fontSize: 14
    } as TextStyle
};

/**
 * Chusoft: the speaker timer (React Native) — same logic as the web version in ../web/SpeakerTimer.
 *
 * @returns {JSX.Element|null}
 */
const SpeakerTimer = () => {
    const { t } = useTranslation();
    const dispatch = useDispatch();
    const [ now, setNow ] = useState(Date.now());
    const turn = useSelector((state: IReduxState) => getSpeakerTurn(state, now));
    const isModerator = useSelector(isLocalParticipantModerator);
    const nextId = useSelector((state: IReduxState) => getRaiseHandsQueue(state)[0]?.id);
    const nextName = useSelector((state: IReduxState) => (nextId ? getParticipantDisplayName(state, nextId) : ''));

    useEffect(() => {
        const interval = setInterval(() => setNow(Date.now()), 500);

        return () => clearInterval(interval);
    }, []);

    const onGive = useCallback(() => {
        if (nextId) {
            dispatch(giveFloor(nextId, DEFAULT_SPEECH_SECONDS));
        }
    }, [ nextId ]);
    const onExtend = useCallback(() => dispatch(extendFloor()), []);
    const onEnd = useCallback(() => dispatch(endFloor()), []);

    if (turn) {
        const left = remainingSeconds(turn, now);

        return (
            <View
                accessibilityLiveRegion = 'polite'
                pointerEvents = 'box-none'
                style = { styles.container }>
                <Text style = { styles.text }>{ t('chusoftSpeaker.speaking', { name: turn.name }) }</Text>
                <Text style = { [ styles.time, left <= 15 && styles.warning ] }>{ formatSeconds(left) }</Text>
                { isModerator && (
                    <>
                        <TouchableOpacity
                            accessibilityRole = 'button'
                            onPress = { onExtend }
                            style = { styles.button }>
                            <Text style = { styles.buttonText }>{ t('chusoftSpeaker.extend') }</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            accessibilityRole = 'button'
                            onPress = { onEnd }
                            style = { styles.button }>
                            <Text style = { styles.buttonText }>{ t('chusoftSpeaker.end') }</Text>
                        </TouchableOpacity>
                    </>
                ) }
            </View>
        );
    }

    if (!isModerator || !nextId) {
        return null;
    }

    return (
        <View
            pointerEvents = 'box-none'
            style = { styles.container }>
            <Text style = { styles.text }>{ t('chusoftSpeaker.next', { name: nextName }) }</Text>
            <TouchableOpacity
                accessibilityRole = 'button'
                onPress = { onGive }
                style = { styles.button }>
                <Text style = { styles.buttonText }>{ t('chusoftSpeaker.giveTo') }</Text>
            </TouchableOpacity>
        </View>
    );
};

export default SpeakerTimer;
