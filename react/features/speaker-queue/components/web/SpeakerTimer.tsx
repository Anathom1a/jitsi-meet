import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch, useSelector } from 'react-redux';
import { makeStyles } from 'tss-react/mui';

import { IReduxState } from '../../../app/types';
import {
    getParticipantDisplayName,
    getRaiseHandsQueue,
    isLocalParticipantModerator
} from '../../../base/participants/functions';
import { endFloor, extendFloor, giveFloor } from '../../actions';
import { DEFAULT_SPEECH_SECONDS, SPEECH_DURATIONS } from '../../constants';
import { formatSeconds, getSpeakerTurn, remainingSeconds } from '../../functions';

const useStyles = makeStyles()(theme => {
    return {
        container: {
            position: 'absolute',
            top: theme.spacing(7),
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 3,
            display: 'flex',
            alignItems: 'center',
            gap: theme.spacing(2),
            padding: `${theme.spacing(1)} ${theme.spacing(2)}`,
            borderRadius: theme.shape.borderRadius,
            backgroundColor: theme.palette.ui02,
            color: theme.palette.text01,
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
            ...theme.typography.bodyShortRegular
        },
        time: {
            fontVariantNumeric: 'tabular-nums',
            fontWeight: 600
        },
        warning: {
            color: theme.palette.warning01
        },
        button: {
            background: 'none',
            border: `1px solid ${theme.palette.ui04}`,
            borderRadius: theme.shape.borderRadius,
            color: theme.palette.text01,
            cursor: 'pointer',
            padding: `2px ${theme.spacing(2)}`
        },
        select: {
            background: theme.palette.ui01,
            color: theme.palette.text01,
            border: `1px solid ${theme.palette.ui04}`,
            borderRadius: theme.shape.borderRadius
        }
    };
});

/**
 * Chusoft: the speaker timer for everybody and the "give the floor to the next raised hand" control for moderators.
 *
 * @returns {JSX.Element|null}
 */
const SpeakerTimer = () => {
    const { t } = useTranslation();
    const dispatch = useDispatch();
    const { classes, cx } = useStyles();
    const [ now, setNow ] = useState(Date.now());
    const [ duration, setDuration ] = useState(DEFAULT_SPEECH_SECONDS);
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
            dispatch(giveFloor(nextId, duration));
        }
    }, [ nextId, duration ]);
    const onExtend = useCallback(() => dispatch(extendFloor()), []);
    const onEnd = useCallback(() => dispatch(endFloor()), []);
    const onDuration = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => setDuration(Number(e.target.value)), []);

    if (turn) {
        const left = remainingSeconds(turn, now);

        return (
            <div
                aria-live = 'polite'
                className = { classes.container }
                role = 'status'>
                <span>{t('chusoftSpeaker.speaking', { name: turn.name })}</span>
                <span className = { cx(classes.time, left <= 15 && classes.warning) }>{formatSeconds(left)}</span>
                {isModerator && (
                    <>
                        <button
                            className = { classes.button }
                            onClick = { onExtend }
                            type = 'button'>
                            {t('chusoftSpeaker.extend')}
                        </button>
                        <button
                            className = { classes.button }
                            onClick = { onEnd }
                            type = 'button'>
                            {t('chusoftSpeaker.end')}
                        </button>
                    </>
                )}
            </div>
        );
    }

    if (!isModerator || !nextId) {
        return null;
    }

    return (
        <div className = { classes.container }>
            <span>{t('chusoftSpeaker.next', { name: nextName })}</span>
            <select
                aria-label = { t('chusoftSpeaker.duration') }
                className = { classes.select }
                onChange = { onDuration }
                value = { duration }>
                {SPEECH_DURATIONS.map(sec => (
                    <option
                        key = { sec }
                        value = { sec }>
                        {t('chusoftSpeaker.minutes', { count: sec / 60 })}
                    </option>
                ))}
            </select>
            <button
                className = { classes.button }
                onClick = { onGive }
                type = 'button'>
                {t('chusoftSpeaker.give')}
            </button>
        </div>
    );
};

export default SpeakerTimer;
