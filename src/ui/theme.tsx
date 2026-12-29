// Thème de l'application : « centre de contrôle » sombre (par défaut) ou clair, polices Chakra Petch et Barlow
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Text as RNText, TextInput as RNTextInput, TextProps, TextInputProps, StyleSheet, TextStyle } from 'react-native';
import { getSetting, setSetting } from '../database/db';

export type ThemeName = 'dark' | 'light';

const DARK = {
  name: 'dark' as ThemeName,
  bg: '#08111F',
  surface: '#0F1B2E',
  raised: '#152641',
  line: '#213657',
  text: '#E4EDFB',
  muted: '#8699BB',
  cyan: '#3DDCEB',
  violet: '#9A86FF',
  ok: '#2FE3A4',
  warn: '#FFB547',
  threat: '#FF8A3D',
  danger: '#FF5470',
  onAccent: '#061021',
};

const LIGHT: typeof DARK = {
  name: 'light',
  bg: '#EDF2FA',
  surface: '#FFFFFF',
  raised: '#F4F7FC',
  line: '#D3DDEE',
  text: '#0C1A33',
  muted: '#5B6C8E',
  cyan: '#0A93AA',
  violet: '#5B47D6',
  ok: '#0E9F6E',
  warn: '#C27A00',
  threat: '#D3611A',
  danger: '#D62F4E',
  onAccent: '#FFFFFF',
};

export type Theme = typeof DARK;

// Polices intégrées dans android/app/src/main/assets/fonts (nom du fichier sans .ttf)
export const FONTS = {
  regular: 'Barlow-Regular',
  medium: 'Barlow-Medium',
  semibold: 'Barlow-SemiBold',
  display: 'ChakraPetch-SemiBold',
  displayBold: 'ChakraPetch-Bold',
};

export const classColor = (t: Theme, riskClass?: string | null) =>
  riskClass === 'Normal' ? t.ok
    : riskClass === 'Anomalie réseau' ? t.warn
      : riskClass === 'Menace potentielle' ? t.threat
        : riskClass === 'Menace confirmée' ? t.danger
          : t.muted;

export const levelColor = (t: Theme, value: number) =>
  value < 30 ? t.ok : value < 55 ? t.warn : value < 75 ? t.threat : t.danger;

interface ThemeState {
  theme: Theme;
  setThemeName: (name: ThemeName) => void;
}

const ThemeContext = createContext<ThemeState>({ theme: DARK, setThemeName: () => {} });

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [name, setName] = useState<ThemeName>('dark');

  useEffect(() => {
    getSetting('theme')
      .then(saved => {
        if (saved === 'light' || saved === 'dark') setName(saved);
      })
      .catch(() => {});
  }, []);

  const value = useMemo(
    () => ({
      theme: name === 'light' ? LIGHT : DARK,
      setThemeName: (next: ThemeName) => {
        setName(next);
        setSetting('theme', next).catch(() => {});
      },
    }),
    [name],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);

// Styles d'un écran recalculés seulement quand le thème change
export function useThemedStyles<T>(make: (t: Theme) => T): T {
  const { theme } = useTheme();
  return useMemo(() => make(theme), [make, theme]);
}

// Police Barlow selon la graisse demandée (les polices intégrées n'ont pas de gras automatique)
const bodyFont = (weight?: TextStyle['fontWeight']) =>
  weight === 'bold' || weight === '600' || weight === '700' || weight === '800' || weight === '900' ? FONTS.semibold
    : weight === '500' ? FONTS.medium
      : FONTS.regular;

// Texte aux couleurs du thème. display : police technique (titres, chiffres)
export function Text({ style, display, ...props }: TextProps & { display?: boolean }) {
  const { theme } = useTheme();
  const flat = StyleSheet.flatten(style) || {};
  const fontFamily = flat.fontFamily ?? (display ? (flat.fontWeight === 'bold' || flat.fontWeight === '700' ? FONTS.displayBold : FONTS.display) : bodyFont(flat.fontWeight));
  return <RNText {...props} style={[{ color: theme.text }, style, { fontFamily, fontWeight: undefined }]} />;
}

export function TextInput({ style, ...props }: TextInputProps) {
  const { theme } = useTheme();
  return (
    <RNTextInput
      placeholderTextColor={theme.muted}
      selectionColor={theme.cyan}
      {...props}
      style={[{ color: theme.text, fontFamily: FONTS.regular }, style]}
    />
  );
}
