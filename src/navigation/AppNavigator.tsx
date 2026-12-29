import React from 'react';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import Svg, { Path, Circle } from 'react-native-svg';
import DashboardScreen from '../screens/DashboardScreen';
import SecurityScreen from '../screens/SecurityScreen';
import NetworkScreen from '../screens/NetworkScreen';
import MapScreen from '../screens/MapScreen';
import SettingsScreen from '../screens/SettingsScreen';
import { useTheme, FONTS } from '../ui/theme';

const Tab = createBottomTabNavigator();

// Icônes des onglets (traits fins, même style que le dashboard web)
const ICONS: Record<string, React.ReactNode> = {
  Dashboard: <Path d="M3 13h4l3-8 4 14 3-6h4" />,
  Security: (
    <>
      <Path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />
      <Path d="m9 12 2 2 4-4" />
    </>
  ),
  Network: <Path d="M5 18v-3M9 18v-6M13 18V9M17 18V5" />,
  Map: (
    <>
      <Path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z" />
      <Path d="M9 4v14M15 6v14" />
    </>
  ),
  Settings: (
    <>
      <Circle cx="12" cy="12" r="3" />
      <Path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" />
    </>
  ),
};

const TabIcon = ({ name, color }: { name: string; color: string }) => (
  <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    {ICONS[name]}
  </Svg>
);

export default function AppNavigator() {
  const { theme } = useTheme();
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        tabBarIcon: ({ color }) => <TabIcon name={route.name} color={color} />,
        tabBarActiveTintColor: theme.cyan,
        tabBarInactiveTintColor: theme.muted,
        tabBarStyle: { backgroundColor: theme.surface, borderTopColor: theme.line },
        tabBarLabelStyle: { fontFamily: FONTS.medium, fontSize: 11 },
        headerStyle: { backgroundColor: theme.surface },
        headerShadowVisible: false,
        headerTitleStyle: { fontFamily: FONTS.display, fontSize: 20, color: theme.text },
      })}>
      <Tab.Screen name="Dashboard" component={DashboardScreen} options={{ title: 'Tableau de bord', tabBarLabel: 'Tableau' }} />
      <Tab.Screen name="Security" component={SecurityScreen} options={{ title: 'Sécurité' }} />
      <Tab.Screen name="Network" component={NetworkScreen} options={{ title: 'Réseau' }} />
      <Tab.Screen name="Map" component={MapScreen} options={{ title: 'Carte' }} />
      <Tab.Screen name="Settings" component={SettingsScreen} options={{ title: 'Paramètres' }} />
    </Tab.Navigator>
  );
}
