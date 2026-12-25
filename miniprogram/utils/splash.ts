import type { SeasonKey } from '../config/features';
import { readStorage, STORAGE_KEYS, writeStorage } from './storage';

export type SplashMode = 'full' | 'short' | 'none';

export interface SplashPersistState {
  readonly seenIntro: boolean;
  readonly lastShownDay: string;
}

export interface ResolveSplashOptions {
  readonly alreadyHandledThisLaunch: boolean;
  readonly replayRequested: boolean;
}

export interface SplashSeasonPalette {
  readonly mistA: string;
  readonly mistB: string;
}

export const SPLASH_DURATIONS = {
  full: 3100,
  fullExitStart: 2150,
  fullFlight: 730,
  fullHandoff: 220,
  short: 1250,
  shortExitStart: 630,
  shortFlight: 440,
  shortHandoff: 180,
  skipFlight: 260,
  skipHandoff: 120,
  skipExit: 380,
} as const;

export const SPLASH_SEASON_PALETTES: Record<SeasonKey, SplashSeasonPalette> = {
  spring: { mistA: '#CFC8EA', mistB: '#F3C8DC' },
  summer: { mistA: '#C8E4EC', mistB: '#D4ECDD' },
  autumn: { mistA: '#F3D5B8', mistB: '#F2D0D6' },
  winter: { mistA: '#D5DCEF', mistB: '#E7D4E8' },
};

let alreadyHandledThisLaunch = false;
let replayRequested = false;

export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function resolveSplashMode(
  state: SplashPersistState | null | undefined,
  todayStr: string,
  opts: ResolveSplashOptions
): SplashMode {
  if (opts.replayRequested) return 'full';
  if (opts.alreadyHandledThisLaunch) return 'none';
  if (!state || !state.seenIntro) return 'full';
  if (state.lastShownDay !== todayStr) return 'short';
  return 'none';
}

function readSplashPersistState(): SplashPersistState | null {
  const raw = readStorage<unknown>(STORAGE_KEYS.SPLASH_STATE, null);
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { seenIntro?: unknown; lastShownDay?: unknown };
  if (typeof record.seenIntro !== 'boolean' || typeof record.lastShownDay !== 'string') {
    return null;
  }
  return { seenIntro: record.seenIntro, lastShownDay: record.lastShownDay };
}

export function consumeStartupSplashMode(now: Date = new Date()): SplashMode {
  const today = getLocalDateKey(now);
  const state = readSplashPersistState();
  const mode = resolveSplashMode(state, today, {
    alreadyHandledThisLaunch,
    replayRequested,
  });
  alreadyHandledThisLaunch = true;
  if (mode === 'full' || mode === 'short') {
    writeStorage<SplashPersistState>(STORAGE_KEYS.SPLASH_STATE, {
      seenIntro: true,
      lastShownDay: today,
    });
    replayRequested = false;
  }
  return mode;
}

export function requestSplashReplay(): void {
  replayRequested = true;
}

export function consumeReplaySplashRequest(): boolean {
  if (!replayRequested) return false;
  replayRequested = false;
  return true;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const value = Number.parseInt(clean, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function buildSoftMistGradient(hex: string, peakAlpha: number): string {
  const [r, g, b] = hexToRgbTuple(hex);
  const s0 = peakAlpha.toFixed(2);
  const s1 = (peakAlpha * 0.86).toFixed(2);
  const s2 = (peakAlpha * 0.56).toFixed(2);
  const s3 = (peakAlpha * 0.24).toFixed(2);
  const s4 = (peakAlpha * 0.06).toFixed(2);
  return `background:radial-gradient(closest-side, rgba(${r}, ${g}, ${b}, ${s0}) 0%, rgba(${r}, ${g}, ${b}, ${s1}) 24%, rgba(${r}, ${g}, ${b}, ${s2}) 50%, rgba(${r}, ${g}, ${b}, ${s3}) 74%, rgba(${r}, ${g}, ${b}, ${s4}) 90%, rgba(${r}, ${g}, ${b}, 0) 100%);`;
}

function buildTopTintGradient(hexA: string, hexB: string): string {
  const [rA, gA, bA] = hexToRgbTuple(hexA);
  const [rB, gB, bB] = hexToRgbTuple(hexB);
  return `background:linear-gradient(180deg, rgba(${rA}, ${gA}, ${bA}, 0.52) 0%, rgba(${rB}, ${gB}, ${bB}, 0.36) 44%, rgba(${rB}, ${gB}, ${bB}, 0.09) 76%, rgba(${rB}, ${gB}, ${bB}, 0) 100%);`;
}

export function buildSplashMistStyles(season: SeasonKey): {
  mistAStyle: string;
  mistBStyle: string;
  topTintStyle: string;
} {
  const palette = SPLASH_SEASON_PALETTES[season] || SPLASH_SEASON_PALETTES.spring;
  return {
    mistAStyle: buildSoftMistGradient(palette.mistA, 0.78),
    mistBStyle: buildSoftMistGradient(palette.mistB, 0.72),
    topTintStyle: buildTopTintGradient(palette.mistA, palette.mistB),
  };
}
