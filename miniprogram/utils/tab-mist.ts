// 三个 Tab 共用启动时刻。负延迟直接定位到当前帧，往返一次才是完整周期。
const startedAt = Date.now();
const startDuration = 5760;
const midDuration = 4640;

export function getTabMist(previousAlternate = false) {
  const elapsed = Math.max(0, Date.now() - startedAt);
  return {
    // 缓存页上只改 delay 会叠加旧动画已播放的时间，切换同轨迹动画使其重新计时。
    mistAlternate: !previousAlternate,
    mistStyle: `--mist-a-duration:${startDuration}ms;--mist-b-duration:${midDuration}ms;` +
      `--mist-a-delay:${-(elapsed % (2 * startDuration))}ms;--mist-b-delay:${-(elapsed % (2 * midDuration))}ms;`,
  };
}
