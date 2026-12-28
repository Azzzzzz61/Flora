// 宿主仅初始化一次，切换视图不重置动画时钟。
const startedAt = Date.now();
const startDuration = 5760;
const midDuration = 4640;

export function getTabMist() {
  const elapsed = Math.max(0, Date.now() - startedAt);
  return {
    mistStyle: `--mist-a-duration:${startDuration}ms;--mist-b-duration:${midDuration}ms;` +
      `--mist-a-delay:${-(elapsed % (2 * startDuration))}ms;--mist-b-delay:${-(elapsed % (2 * midDuration))}ms;`,
  };
}
