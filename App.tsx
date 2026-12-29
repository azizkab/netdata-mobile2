import React, { useEffect } from 'react';
import { PermissionsAndroid, Permission, Platform, StatusBar } from 'react-native';
import { NavigationContainer, DarkTheme, DefaultTheme } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AppNavigator from './src/navigation/AppNavigator';
import { saveDeviceInfo } from './src/database/db';
import { startCollector } from './src/services/collector';
import { ThemeProvider, useTheme, FONTS } from './src/ui/theme';

const requestPermissions = async () => {
  const permissions: Permission[] = [
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
  ];
  if (Number(Platform.Version) >= 33) {
    permissions.push(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  }
  await PermissionsAndroid.requestMultiple(permissions);
};

export default function App() {
  useEffect(() => {
    const init = async () => {
      try {
        await requestPermissions();
        await saveDeviceInfo();
      } catch (e) {
        console.warn('Initialisation :', e);
      }
      startCollector();
    };
    init();
  }, []);

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <ThemedNavigation />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

// Couleurs de la navigation (en-têtes, fonds d'écran) selon le thème choisi
function ThemedNavigation() {
  const { theme } = useTheme();
  const base = theme.name === 'dark' ? DarkTheme : DefaultTheme;
  const navTheme = {
    ...base,
    colors: { ...base.colors, primary: theme.cyan, background: theme.bg, card: theme.surface, text: theme.text, border: theme.line },
    fonts: {
      regular: { fontFamily: FONTS.regular, fontWeight: 'normal' as const },
      medium: { fontFamily: FONTS.medium, fontWeight: 'normal' as const },
      bold: { fontFamily: FONTS.semibold, fontWeight: 'normal' as const },
      heavy: { fontFamily: FONTS.display, fontWeight: 'normal' as const },
    },
  };
  return (
    <>
      <StatusBar barStyle={theme.name === 'dark' ? 'light-content' : 'dark-content'} />
      <NavigationContainer theme={navTheme}>
        <AppNavigator />
      </NavigationContainer>
    </>
  );
}