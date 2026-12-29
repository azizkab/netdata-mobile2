// Signal radio : détection automatique de la source (Wi-Fi ou réseau mobile) et courbe en direct
import React, { useState } from 'react';
import { View, LayoutChangeEvent } from 'react-native';
import Svg, { Rect, Line, Polyline, Text as SvgText } from 'react-native-svg';
import { Theme, FONTS } from './theme';

export type SignalScale = 'wifi' | 'nr' | 'lte' | 'umts' | 'gsm';

// Seuils de qualité par technologie (Excellent / Bon / Moyen / Faible), en dBm
export const SIGNAL_SCALES: Record<SignalScale, { label: string; steps: number[] }> = {
  wifi: { label: 'Wi-Fi (RSSI)', steps: [-50, -60, -70] },
  nr: { label: '5G (SS-RSRP)', steps: [-80, -90, -100] },
  lte: { label: '4G (RSRP)', steps: [-80, -90, -100] },
  umts: { label: '3G (RSCP)', steps: [-75, -85, -95] },
  gsm: { label: '2G (RSSI)', steps: [-70, -85, -100] },
};
export const QUALITY_NAMES = ['Excellent', 'Bon', 'Moyen', 'Faible'];

export interface SignalSample {
  t: number;
  dbm: number;
  scale: SignalScale;
  tech: string;
}

// Choisit le signal pertinent : Wi-Fi si c'est la connexion active, sinon le réseau mobile (mesure adaptée à la technologie)
export function detectSignal(
  transport: string | undefined,
  wifiRssi: number | null | undefined,
  networkType: string | undefined,
  mobileDbm: number | null | undefined,
): Omit<SignalSample, 't'> | null {
  if ((transport === 'Wi-Fi' || transport === 'VPN') && typeof wifiRssi === 'number') {
    return { dbm: wifiRssi, scale: 'wifi', tech: 'Wi-Fi' };
  }
  if (typeof mobileDbm !== 'number' || !networkType) return null;
  const scale: SignalScale =
    networkType === '5G SA' ? 'nr' : networkType === '3G' ? 'umts' : networkType === '2G' ? 'gsm' : 'lte';
  return { dbm: mobileDbm, scale, tech: networkType };
}

export const qualityIndex = (scale: SignalScale, dbm: number) => {
  const i = SIGNAL_SCALES[scale].steps.findIndex(s => dbm >= s);
  return i === -1 ? 3 : i;
};

export const qualityColors = (t: Theme) => [t.ok, t.cyan, t.warn, t.danger];

// Nombre de barres (1 à 4) pour l'indicateur de signal
export const signalBars = (scale: SignalScale, dbm: number) => 4 - qualityIndex(scale, dbm);

const Y_MAX = -35;
const Y_MIN = -125;
const PAD_LEFT = 34;
const PAD_RIGHT = 6;
const PAD_TOP = 8;
const PAD_BOTTOM = 18;

// Courbe du signal : zones de qualité de la technologie actuelle, ligne colorée selon la qualité de chaque mesure,
// trait vertical à chaque changement de source ou de technologie
export function SignalChart({ samples, theme, height = 170, spanLabel }: {
  samples: SignalSample[];
  theme: Theme;
  height?: number;
  spanLabel: string;
}) {
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const colors = qualityColors(theme);
  const plotW = Math.max(1, width - PAD_LEFT - PAD_RIGHT);
  const plotH = height - PAD_TOP - PAD_BOTTOM;
  const y = (dbm: number) => PAD_TOP + ((Y_MAX - Math.max(Y_MIN, Math.min(Y_MAX, dbm))) / (Y_MAX - Y_MIN)) * plotH;
  const t0 = samples.length ? samples[0].t : 0;
  const t1 = samples.length ? samples[samples.length - 1].t : 1;
  const x = (t: number) => PAD_LEFT + (t1 === t0 ? plotW : ((t - t0) / (t1 - t0)) * plotW);

  const current = samples[samples.length - 1];
  const steps = SIGNAL_SCALES[current ? current.scale : 'lte'].steps;
  const bands = [Y_MAX, ...steps, Y_MIN];

  return (
    <View onLayout={onLayout} style={{ height }}>
      {width > 0 && (
        <Svg width={width} height={height}>
          {bands.slice(0, -1).map((top, i) => (
            <Rect key={`b${i}`} x={PAD_LEFT} y={y(top)} width={plotW} height={y(bands[i + 1]) - y(top)} fill={colors[i]} opacity={0.08} />
          ))}
          {[-40, -60, -80, -100, -120].map(v => (
            <React.Fragment key={`g${v}`}>
              <Line x1={PAD_LEFT} x2={PAD_LEFT + plotW} y1={y(v)} y2={y(v)} stroke={theme.line} strokeDasharray="3 6" strokeWidth={1} />
              <SvgText x={PAD_LEFT - 6} y={y(v) + 4} fontSize={10} fill={theme.muted} textAnchor="end" fontFamily={FONTS.regular}>{v}</SvgText>
            </React.Fragment>
          ))}
          {samples.slice(1).map((s, i) => {
            const p = samples[i];
            const changed = p.scale !== s.scale || p.tech !== s.tech;
            return (
              <React.Fragment key={`s${s.t}`}>
                {changed && (
                  <>
                    <Line x1={x(s.t)} x2={x(s.t)} y1={PAD_TOP} y2={PAD_TOP + plotH} stroke={theme.violet} strokeDasharray="4 4" strokeWidth={1} />
                    <SvgText x={x(s.t) + 3} y={PAD_TOP + 10} fontSize={10} fill={theme.violet} fontFamily={FONTS.medium}>{s.tech}</SvgText>
                  </>
                )}
                <Polyline
                  points={`${x(p.t)},${y(p.dbm)} ${x(s.t)},${y(s.dbm)}`}
                  stroke={colors[qualityIndex(s.scale, s.dbm)]}
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  fill="none"
                />
              </React.Fragment>
            );
          })}
          <SvgText x={PAD_LEFT} y={height - 4} fontSize={10} fill={theme.muted} fontFamily={FONTS.regular}>{spanLabel}</SvgText>
          <SvgText x={PAD_LEFT + plotW} y={height - 4} fontSize={10} fill={theme.muted} textAnchor="end" fontFamily={FONTS.regular}>maintenant</SvgText>
        </Svg>
      )}
    </View>
  );
}
