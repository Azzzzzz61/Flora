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
  full: 2800,
  short: 1100,
  exit: 500,
  skipExit: 320,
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
  const mid = (peakAlpha * 0.48).toFixed(2);
  const edge = (peakAlpha * 0.14).toFixed(2);
  return `background:radial-gradient(closest-side, rgba(${r}, ${g}, ${b}, ${peakAlpha.toFixed(2)}) 0%, rgba(${r}, ${g}, ${b}, ${mid}) 46%, rgba(${r}, ${g}, ${b}, ${edge}) 74%, rgba(${r}, ${g}, ${b}, 0) 100%);`;
}

export function buildSplashMistStyles(season: SeasonKey): { mistAStyle: string; mistBStyle: string } {
  const palette = SPLASH_SEASON_PALETTES[season] || SPLASH_SEASON_PALETTES.spring;
  return {
    mistAStyle: buildSoftMistGradient(palette.mistA, 0.62),
    mistBStyle: buildSoftMistGradient(palette.mistB, 0.58),
  };
}
