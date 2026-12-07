import { FEATURES, type SeasonKey } from './config/features';
import { getNavMetrics, type NavMetrics } from './utils/nav';
import { readStorage, STORAGE_KEYS, writeStorage } from './utils/storage';

export interface FloraAppOption {
  globalData: {
    season: SeasonKey;
    navMetrics: NavMetrics;
  };
  setSeason(season: SeasonKey): void;
}

App<FloraAppOption>({
  globalData: {
    season: FEATURES.DEFAULT_SEASON,
    navMetrics: getNavMetrics(),
  },

  onLaunch() {
    const savedSeason = readStorage<SeasonKey>(STORAGE_KEYS.SEASON, FEATURES.DEFAULT_SEASON);
    this.globalData.season = savedSeason;
    this.globalData.navMetrics = getNavMetrics();
  },

  setSeason(season: SeasonKey) {
    this.globalData.season = season;
    writeStorage(STORAGE_KEYS.SEASON, season);
  },
});
