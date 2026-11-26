import { generateRoomWithoutSeparator } from '@jitsi/js-utils/random';
import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, TextStyle, TouchableOpacity, View, ViewStyle } from 'react-native';

import BaseTheme from '../../../base/ui/components/BaseTheme.native';
import Button from '../../../base/ui/components/native/Button';
import { BUTTON_TYPES } from '../../../base/ui/constants.native';
import { screen } from '../../../mobile/navigation/routes';
import { CABINET_SECTIONS } from '../../functions';

interface IProps {

    /**
     * Whether the hero is hidden (e.g. while the settings tab is open).
     */
    hidden?: boolean;

    /**
     * Stack navigation of the welcome screen.
     */
    navigation: any;
}

const styles = {
    hero: {
        backgroundColor: BaseTheme.palette.ui02,
        borderRadius: 16,
        marginHorizontal: BaseTheme.spacing[3],
        marginTop: BaseTheme.spacing[3],
        padding: BaseTheme.spacing[4]
    } as ViewStyle,
    title: {
        color: BaseTheme.palette.text01,
        fontSize: 24,
        fontWeight: '700'
    } as TextStyle,
    subtitle: {
        color: BaseTheme.palette.text02,
        fontSize: 15,
        lineHeight: 21,
        marginBottom: BaseTheme.spacing[3],
        marginTop: BaseTheme.spacing[1]
    } as TextStyle,
    buttons: {
        flexDirection: 'row',
        gap: BaseTheme.spacing[2]
    } as ViewStyle,
    button: {
        flex: 1
    } as ViewStyle,
    chips: {
        gap: BaseTheme.spacing[2],
        paddingHorizontal: BaseTheme.spacing[3],
        paddingTop: BaseTheme.spacing[3]
    } as ViewStyle,
    chip: {
        backgroundColor: BaseTheme.palette.ui03,
        borderRadius: 18,
        paddingHorizontal: BaseTheme.spacing[3],
        paddingVertical: BaseTheme.spacing[2]
    } as ViewStyle,
    chipText: {
        color: BaseTheme.palette.text01,
        fontSize: 14
    } as TextStyle
};

/**
 * Chusoft: the top of the welcome screen — «New meeting» (through the cabinet, so the organizer gets the token of
 * their plan), the cabinet and quick links to its sections.
 *
 * @returns {JSX.Element|null}
 */
const WelcomeHero = ({ hidden, navigation }: IProps) => {
    const { t } = useTranslation();

    const openCabinet = useCallback((path: string, title?: string) => {
        navigation.navigate(screen.cabinet, { path, title });
    }, [ navigation ]);
    const onNewMeeting = useCallback(() => {
        openCabinet(`/meet/${generateRoomWithoutSeparator().toLowerCase()}`, t('chusoftCabinet.newMeeting'));
    }, [ openCabinet ]);
    const onCabinet = useCallback(() => openCabinet('/account'), [ openCabinet ]);

    if (hidden) {
        return null;
    }

    return (
        <View>
            <View style = { styles.hero }>
                <Text style = { styles.title }>{ t('chusoftCabinet.heroTitle') }</Text>
                <Text style = { styles.subtitle }>{ t('chusoftCabinet.heroSubtitle') }</Text>
                <View style = { styles.buttons }>
                    <Button
                        accessibilityLabel = 'chusoftCabinet.newMeeting'
                        labelKey = 'chusoftCabinet.newMeeting'
                        onClick = { onNewMeeting }
                        style = { styles.button }
                        type = { BUTTON_TYPES.PRIMARY } />
                    <Button
                        accessibilityLabel = 'chusoftCabinet.title'
                        labelKey = 'chusoftCabinet.title'
                        onClick = { onCabinet }
                        style = { styles.button }
                        type = { BUTTON_TYPES.SECONDARY } />
                </View>
            </View>
            <ScrollView
                contentContainerStyle = { styles.chips }
                horizontal = { true }
                showsHorizontalScrollIndicator = { false }>
                { CABINET_SECTIONS.map(section => (
                    <TouchableOpacity
                        accessibilityRole = 'button'
                        key = { section.key }
                        // eslint-disable-next-line react/jsx-no-bind
                        onPress = { () => openCabinet(section.path, t(`chusoftCabinet.sections.${section.key}`)) }
                        style = { styles.chip }>
                        <Text style = { styles.chipText }>{ t(`chusoftCabinet.sections.${section.key}`) }</Text>
                    </TouchableOpacity>
                )) }
            </ScrollView>
        </View>
    );
};

export default WelcomeHero;
