import { ensureCloudInit, FEATURES, type SeasonKey } from './config/features';
import { getNavMetrics, type NavMetrics } from './utils/nav';
import { markLazyLoadFallback } from './utils/overlay-stack';
import { readStorage, STORAGE_KEYS, writeStorage } from './utils/storage';

export { ensureCloudInit };

export interface FloraAppOption {
  globalData: {
    season: SeasonKey;
    navMetrics: NavMetrics;
    cloudReady: boolean;
    cloudError: string;
  };
  setSeason(season: SeasonKey): void;
}

App<FloraAppOption>({
  globalData: {
    season: FEATURES.DEFAULT_SEASON,
    navMetrics: getNavMetrics(),
    cloudReady: false,
    cloudError: '',
  },

  onLaunch() {
    const savedSeason = readStorage<SeasonKey>(STORAGE_KEYS.SEASON, FEATURES.DEFAULT_SEASON);
    this.globalData.season = savedSeason;
    this.globalData.navMetrics = getNavMetrics();

    if (!FEATURES.USE_MOCK_DATA) {
      const initResult = ensureCloudInit();
      this.globalData.cloudReady = initResult.ok;
      this.globalData.cloudError = initResult.error;
    } else {
      this.globalData.cloudReady = false;
      this.globalData.cloudError = '';
    }

    const wxLazy = wx as typeof wx & {
      onLazyLoadError?: (cb: (res: { errMsg?: string }) => void) => void;
    };
    wxLazy.onLazyLoadError?.((res) => {
      markLazyLoadFallback(res?.errMsg || 'lazy_load_error');
    });
  },

  setSeason(season: SeasonKey) {
    this.globalData.season = season;
    writeStorage(STORAGE_KEYS.SEASON, season);
  },
});
