import { FEATURES, type SeasonKey } from '../../config/features';
import { BRAND_ASSETS, resolveMediaUrl, SPLASH_BLOOM_ASSETS } from '../../config/media';
import { getSeasonMeta } from '../../config/seasons';
import { SPLASH_DURATIONS } from '../../utils/splash';

type ActiveSplashMode = 'full' | 'short';
type TimerKey = 'exitTimer' | 'revealTimer' | 'handoffTimer' | 'finishTimer';

const VALID_SEASONS: readonly SeasonKey[] = ['spring', 'summer', 'autumn', 'winter'];
const TIMER_KEYS: readonly TimerKey[] = ['exitTimer', 'revealTimer', 'handoffTimer', 'finishTimer'];

const normalizeSeason = (v: string): SeasonKey =>
  (VALID_SEASONS as readonly string[]).includes(v) ? (v as SeasonKey) : FEATURES.DEFAULT_SEASON;

interface SplashRuntimeFields {
  exitTimer?: ReturnType<typeof setTimeout>;
  revealTimer?: ReturnType<typeof setTimeout>;
  handoffTimer?: ReturnType<typeof setTimeout>;
  finishTimer?: ReturnType<typeof setTimeout>;
  activeRunKey?: string;
  hasFinished?: boolean;
  hasRevealed?: boolean;
  hasHandoff?: boolean;
}

Component({
  properties: {
    visible: { type: Boolean, value: false },
    mode: { type: String, value: 'full' },
    season: { type: String, value: FEATURES.DEFAULT_SEASON },
    replayKey: { type: Number, value: 0 },
  },

  data: {
    activeMode: 'full' as ActiveSplashMode,
    seasonClass: getSeasonMeta(FEATURES.DEFAULT_SEASON).className,
    bloomSrc: resolveMediaUrl(SPLASH_BLOOM_ASSETS[FEATURES.DEFAULT_SEASON]),
    wordmarkSrc: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
    exiting: false,
    skipExit: false,
  },

  observers: {
    'visible, mode, season, replayKey'(visible: boolean, mode: string, season: string, replayKey: number) {
      if (!visible) {
        this.resetAndClear();
        return;
      }
      const nextMode: ActiveSplashMode = mode === 'short' ? 'short' : 'full';
      const nextSeason = normalizeSeason(season);
      const runKey = `${nextMode}:${nextSeason}:${replayKey}`;
      const rt = this as unknown as SplashRuntimeFields;
      if (rt.activeRunKey === runKey && !rt.hasFinished) return;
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
      const rt = this as unknown as SplashRuntimeFields;
      for (const key of TIMER_KEYS) {
        if (rt[key] !== undefined) {
          clearTimeout(rt[key]);
          rt[key] = undefined;
        }
      }
    },

    resetAndClear() {
      const rt = this as unknown as SplashRuntimeFields;
      this.clearTimers();
      rt.activeRunKey = undefined;
      rt.hasFinished = false;
      rt.hasRevealed = false;
      rt.hasHandoff = false;
      if (this.data.exiting || this.data.skipExit) this.setData({ exiting: false, skipExit: false });
    },

    startRun(mode: ActiveSplashMode, season: SeasonKey, runKey: string) {
      const rt = this as unknown as SplashRuntimeFields;
      this.clearTimers();
      rt.activeRunKey = runKey;
      rt.hasFinished = false;
      rt.hasRevealed = false;
      rt.hasHandoff = false;

      this.setData({
        activeMode: mode,
        seasonClass: getSeasonMeta(season).className,
        bloomSrc: resolveMediaUrl(SPLASH_BLOOM_ASSETS[season]),
        wordmarkSrc: resolveMediaUrl(BRAND_ASSETS.wordmarkEn),
        exiting: false,
        skipExit: false,
      });

      const s = mode === 'short';
      const exitAt = s ? SPLASH_DURATIONS.shortExitStart : SPLASH_DURATIONS.fullExitStart;
      const revealAt = exitAt + (s ? SPLASH_DURATIONS.shortRevealDelay : SPLASH_DURATIONS.fullRevealDelay);
      const revealMs = s ? SPLASH_DURATIONS.shortReveal : SPLASH_DURATIONS.fullReveal;
      const handoffAt = exitAt + (s ? SPLASH_DURATIONS.shortFlight : SPLASH_DURATIONS.fullFlight);
      const handoffMs = s ? SPLASH_DURATIONS.shortHandoff : SPLASH_DURATIONS.fullHandoff;
      const totalMs = s ? SPLASH_DURATIONS.short : SPLASH_DURATIONS.full;

      rt.exitTimer = setTimeout(() => {
        rt.exitTimer = undefined;
        if (!rt.hasFinished && !this.data.exiting) {
          this.setData({ exiting: true, skipExit: false });
          this.triggerEvent('phasechange', { phase: 'exiting', skipExit: false });
        }
      }, exitAt);
      rt.revealTimer = setTimeout(() => { rt.revealTimer = undefined; this.beginReveal(revealMs); }, revealAt);
      rt.handoffTimer = setTimeout(() => { rt.handoffTimer = undefined; this.beginHandoff(handoffMs); }, handoffAt);
      rt.finishTimer = setTimeout(() => { rt.finishTimer = undefined; this.complete(); }, totalMs);
    },

    onSkip() {
      const rt = this as unknown as SplashRuntimeFields;
      if (this.data.activeMode !== 'full' || rt.hasFinished || this.data.exiting || this.data.skipExit) return;
      this.clearTimers();
      this.setData({ exiting: true, skipExit: true });
      this.triggerEvent('phasechange', { phase: 'exiting', skipExit: true });

      rt.revealTimer = setTimeout(() => {
        rt.revealTimer = undefined;
        this.beginReveal(SPLASH_DURATIONS.skipReveal);
      }, SPLASH_DURATIONS.skipRevealDelay);
      rt.handoffTimer = setTimeout(() => {
        rt.handoffTimer = undefined;
        this.beginHandoff(SPLASH_DURATIONS.skipHandoff);
      }, SPLASH_DURATIONS.skipFlight);
      rt.finishTimer = setTimeout(() => { rt.finishTimer = undefined; this.complete(); }, SPLASH_DURATIONS.skipExit);
    },

    beginReveal(revealMs: number) {
      const rt = this as unknown as SplashRuntimeFields;
      if (rt.hasFinished || rt.hasRevealed) return;
      rt.hasRevealed = true;
      this.triggerEvent('phasechange', { phase: 'reveal', revealMs });
    },

    beginHandoff(handoffMs: number) {
      const rt = this as unknown as SplashRuntimeFields;
      if (rt.hasFinished || rt.hasHandoff) return;
      rt.hasHandoff = true;
      this.triggerEvent('phasechange', { phase: 'handoff', handoffMs });
    },

    complete() {
      const rt = this as unknown as SplashRuntimeFields;
      if (rt.hasFinished) return;
      rt.hasFinished = true;
      this.clearTimers();
      this.triggerEvent('finish');
    },
  },
});
