import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl, SPLASH_BLOOM_ASSETS } from '../../config/media';
import { buildSplashMistStyles, SPLASH_DURATIONS } from '../../utils/splash';

type ActiveSplashMode = 'full' | 'short';

const SHORT_EXIT_MS = 380;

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
  finishTimer?: ReturnType<typeof setTimeout>;
  activeRunKey?: string;
  hasFinished?: boolean;
}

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
    bloomSrc: resolveMediaUrl(SPLASH_BLOOM_ASSETS[FEATURES.DEFAULT_SEASON]),
    wordmarkSrc: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
    mistAStyle: buildSplashMistStyles(FEATURES.DEFAULT_SEASON).mistAStyle,
    mistBStyle: buildSplashMistStyles(FEATURES.DEFAULT_SEASON).mistBStyle,
    exiting: false,
    skipExit: false,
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
      if (this.data.exiting || this.data.skipExit) {
        this.setData({ exiting: false, skipExit: false });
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
        bloomSrc: resolveMediaUrl(SPLASH_BLOOM_ASSETS[season]),
        wordmarkSrc: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
        mistAStyle: mist.mistAStyle,
        mistBStyle: mist.mistBStyle,
        exiting: false,
        skipExit: false,
      });

      const totalMs = mode === 'short' ? SPLASH_DURATIONS.short : SPLASH_DURATIONS.full;
      const exitMs = mode === 'short' ? SHORT_EXIT_MS : SPLASH_DURATIONS.exit;
      const exitStartMs = Math.max(0, totalMs - exitMs);

      runtime.exitTimer = setTimeout(() => {
        runtime.exitTimer = undefined;
        if (!runtime.hasFinished) {
          this.setData({ exiting: true, skipExit: false });
        }
      }, exitStartMs);

      runtime.finishTimer = setTimeout(() => {
        runtime.finishTimer = undefined;
        this.complete();
      }, totalMs);
    },

    onSkip() {
      const runtime = this as unknown as SplashRuntimeFields;
      if (this.data.activeMode !== 'full' || runtime.hasFinished || this.data.skipExit) {
        return;
      }
      this.clearTimers();
      this.setData({ exiting: true, skipExit: true });
      runtime.finishTimer = setTimeout(() => {
        runtime.finishTimer = undefined;
        this.complete();
      }, SPLASH_DURATIONS.skipExit);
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
