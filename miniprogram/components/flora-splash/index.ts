import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl, SPLASH_BLOOM_ASSETS } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { buildSplashMistStyles, SPLASH_DURATIONS } from '../../utils/splash';

type ActiveSplashMode = 'full' | 'short';

const VALID_SEASONS: readonly SeasonKey[] = ['spring', 'summer', 'autumn', 'winter'];

function normalizeSeason(value: string): SeasonKey {
  return (VALID_SEASONS as readonly string[]).includes(value)
    ? (value as SeasonKey)
    : FEATURES.DEFAULT_SEASON;
}

function normalizeMode(value: string): ActiveSplashMode {
  return value === 'short' ? 'short' : 'full';
}

interface SplashRuntimeFields {
  exitTimer?: ReturnType<typeof setTimeout>;
  handoffTimer?: ReturnType<typeof setTimeout>;
  finishTimer?: ReturnType<typeof setTimeout>;
  activeRunKey?: string;
  hasFinished?: boolean;
}

const DEFAULT_MIST = buildSplashMistStyles(FEATURES.DEFAULT_SEASON);

Component({
  properties: {
    visible: {
      type: Boolean,
      value: false,
    },
    mode: {
      type: String,
      value: 'full',
    },
    season: {
      type: String,
      value: FEATURES.DEFAULT_SEASON,
    },
    replayKey: {
      type: Number,
      value: 0,
    },
  },

  data: {
    activeMode: 'full' as ActiveSplashMode,
    seasonClass: getSeasonMeta(FEATURES.DEFAULT_SEASON).className,
    bloomSrc: resolveMediaUrl(SPLASH_BLOOM_ASSETS[FEATURES.DEFAULT_SEASON]),
    wordmarkSrc: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
    mistAStyle: DEFAULT_MIST.mistAStyle,
    mistBStyle: DEFAULT_MIST.mistBStyle,
    topTintStyle: DEFAULT_MIST.topTintStyle,
    exiting: false,
    skipExit: false,
    handoff: false,
  },

  observers: {
    'visible, mode, season, replayKey'(visible: boolean, mode: string, season: string, replayKey: number) {
      if (!visible) {
        this.resetAndClear();
        return;
      }
      const nextMode = normalizeMode(mode);
      const nextSeason = normalizeSeason(season);
      const runKey = `${nextMode}:${nextSeason}:${replayKey}`;
      const runtime = this as unknown as SplashRuntimeFields;
      if (runtime.activeRunKey === runKey && !runtime.hasFinished) {
        return;
      }
      this.startRun(nextMode, nextSeason, runKey);
    },
  },

  lifetimes: {
    detached() {
      this.clearTimers();
    },
  },

  methods: {
    noop() {},

    clearTimers() {
      const runtime = this as unknown as SplashRuntimeFields;
      if (runtime.exitTimer !== undefined) {
        clearTimeout(runtime.exitTimer);
        runtime.exitTimer = undefined;
      }
      if (runtime.handoffTimer !== undefined) {
        clearTimeout(runtime.handoffTimer);
        runtime.handoffTimer = undefined;
      }
      if (runtime.finishTimer !== undefined) {
        clearTimeout(runtime.finishTimer);
        runtime.finishTimer = undefined;
      }
    },

    resetAndClear() {
      const runtime = this as unknown as SplashRuntimeFields;
      this.clearTimers();
      runtime.activeRunKey = undefined;
      runtime.hasFinished = false;
      if (this.data.exiting || this.data.skipExit || this.data.handoff) {
        this.setData({ exiting: false, skipExit: false, handoff: false });
      }
    },

    startRun(mode: ActiveSplashMode, season: SeasonKey, runKey: string) {
      const runtime = this as unknown as SplashRuntimeFields;
      this.clearTimers();
      runtime.activeRunKey = runKey;
      runtime.hasFinished = false;

      const mist = buildSplashMistStyles(season);
      this.setData({
        activeMode: mode,
        seasonClass: getSeasonMeta(season).className,
        bloomSrc: resolveMediaUrl(SPLASH_BLOOM_ASSETS[season]),
        wordmarkSrc: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
        mistAStyle: mist.mistAStyle,
        mistBStyle: mist.mistBStyle,
        topTintStyle: mist.topTintStyle,
        exiting: false,
        skipExit: false,
        handoff: false,
      });

      const isShort = mode === 'short';
      const exitStartMs = isShort ? SPLASH_DURATIONS.shortExitStart : SPLASH_DURATIONS.fullExitStart;
      const flightMs = isShort ? SPLASH_DURATIONS.shortFlight : SPLASH_DURATIONS.fullFlight;
      const handoffMs = isShort ? SPLASH_DURATIONS.shortHandoff : SPLASH_DURATIONS.fullHandoff;
      const totalMs = isShort ? SPLASH_DURATIONS.short : SPLASH_DURATIONS.full;

      runtime.exitTimer = setTimeout(() => {
        runtime.exitTimer = undefined;
        if (!runtime.hasFinished) {
          this.setData({ exiting: true, skipExit: false });
        }
      }, exitStartMs);

      runtime.handoffTimer = setTimeout(() => {
        runtime.handoffTimer = undefined;
        this.beginHandoff(handoffMs);
      }, exitStartMs + flightMs);

      runtime.finishTimer = setTimeout(() => {
        runtime.finishTimer = undefined;
        this.complete();
      }, totalMs);
    },

    onSkip() {
      const runtime = this as unknown as SplashRuntimeFields;
      if (
        this.data.activeMode !== 'full' ||
        runtime.hasFinished ||
        this.data.skipExit ||
        this.data.handoff
      ) {
        return;
      }
      this.clearTimers();
      this.setData({ exiting: true, skipExit: true, handoff: false });

      runtime.handoffTimer = setTimeout(() => {
        runtime.handoffTimer = undefined;
        this.beginHandoff(SPLASH_DURATIONS.skipHandoff);
      }, SPLASH_DURATIONS.skipFlight);

      runtime.finishTimer = setTimeout(() => {
        runtime.finishTimer = undefined;
        this.complete();
      }, SPLASH_DURATIONS.skipExit);
    },

    beginHandoff(durationMs: number) {
      const runtime = this as unknown as SplashRuntimeFields;
      if (runtime.hasFinished || this.data.handoff) return;
      this.setData({ handoff: true });
      this.triggerEvent('handoff', { durationMs });
    },

    complete() {
      const runtime = this as unknown as SplashRuntimeFields;
      if (runtime.hasFinished) return;
      runtime.hasFinished = true;
      this.clearTimers();
      this.triggerEvent('finish');
    },
  },
});
