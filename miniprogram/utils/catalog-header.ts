import { getNavMetrics } from './nav';

const FORM_TABS_HEIGHT = 44;

export function getHeaderLayout() {
  const nav = getNavMetrics();
  return {
    statusBarHeight: nav.statusBarHeight,
    searchRowHeight: nav.totalHeaderHeight,
    headerHeight: nav.totalHeaderHeight + FORM_TABS_HEIGHT,
    tabsHeight: FORM_TABS_HEIGHT,
    searchRight: nav.capsuleWidth + nav.capsuleRightGap + 9,
  };
}
