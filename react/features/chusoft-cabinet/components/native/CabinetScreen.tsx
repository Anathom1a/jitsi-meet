import { Route } from '@react-navigation/native';
import React, { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Linking, View, ViewStyle } from 'react-native';
import { WebView } from 'react-native-webview';
import { useDispatch, useSelector } from 'react-redux';

import { appNavigate } from '../../../app/actions.native';
import { getDefaultURL } from '../../../app/functions.native';
import { IReduxState } from '../../../app/types';
import JitsiScreen from '../../../base/modal/components/JitsiScreen';
import LoadingIndicator from '../../../base/react/components/native/LoadingIndicator';
import { StyleType } from '../../../base/styles/functions.any';
import BaseTheme from '../../../base/ui/components/BaseTheme.native';
import { CABINET_URL, classifyCabinetUrl } from '../../functions';

interface IProps {

    /**
     * Stack navigation.
     */
    navigation: any;

    /**
     * Optional cabinet path to open, e.g. /account/booking or /meet/<room>.
     */
    route: Route<'', { path?: string; title?: string; }>;
}

const styles = {
    screen: {
        backgroundColor: BaseTheme.palette.ui01,
        flex: 1
    } as ViewStyle,
    webView: {
        backgroundColor: BaseTheme.palette.ui01,
        flex: 1
    } as ViewStyle,
    loading: {
        alignItems: 'center',
        backgroundColor: BaseTheme.palette.ui01,
        bottom: 0,
        justifyContent: 'center',
        left: 0,
        position: 'absolute',
        right: 0,
        top: 0
    } as ViewStyle
};

/**
 * Chusoft: the cabinet (tariffs, calendar, booking, webinars, recordings, statistics) inside the app. Meeting links
 * from the cabinet — including «Start the meeting» with the organizer token and webinar tickets — open in the app's
 * own conference instead of the browser.
 *
 * @returns {JSX.Element}
 */
const CabinetScreen = ({ navigation, route }: IProps) => {
    const { t } = useTranslation();
    const dispatch = useDispatch();
    const meetingServer = useSelector((state: IReduxState) => getDefaultURL(state));
    const webView = useRef<WebView>(null);
    const canGoBack = useRef(false);
    const path = route.params?.path ?? '/account';

    useEffect(() => {
        navigation.setOptions({ headerTitle: route.params?.title ?? t('chusoftCabinet.title') });
    }, [ route.params?.title ]);

    // Кнопка «Назад» Android сначала листает историю кабинета.
    useEffect(() => {
        const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
            if (canGoBack.current) {
                webView.current?.goBack();

                return true;
            }

            return false;
        });

        return () => subscription.remove();
    }, []);

    const onShouldStartLoad = useCallback((request: { url: string; }) => {
        const decision = classifyCabinetUrl(request.url, meetingServer);

        if (decision.action === 'meeting') {
            dispatch(appNavigate(decision.url));

            return false;
        }
        if (decision.action === 'external') {
            Linking.openURL(decision.url).catch(() => undefined);

            return false;
        }

        return true;
    }, [ meetingServer ]);

    const onNavigationStateChange = useCallback((state: { canGoBack: boolean; }) => {
        canGoBack.current = state.canGoBack;
    }, []);

    const renderLoading = useCallback(() => (
        <View style = { styles.loading }>
            <LoadingIndicator
                color = { BaseTheme.palette.icon01 }
                size = 'large' />
        </View>
    ), []);

    return (
        <JitsiScreen style = { styles.screen as StyleType }>
            <WebView
                allowsBackForwardNavigationGestures = { true }
                onNavigationStateChange = { onNavigationStateChange }
                onShouldStartLoadWithRequest = { onShouldStartLoad }
                ref = { webView }
                renderLoading = { renderLoading }
                setSupportMultipleWindows = { false }
                sharedCookiesEnabled = { true }
                source = {{ uri: `${CABINET_URL}${path}` }}
                startInLoadingState = { true }
                style = { styles.webView } />
        </JitsiScreen>
    );
};

export default CabinetScreen;
