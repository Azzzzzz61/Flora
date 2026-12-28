// 高频坐标只存在逻辑层。遮罩进度在 4–28px 间分六段更新。
export const scrollData = {
  _active: false,
  _idleSince: 0,
  _turn: 0,
  _bookmark: null as Bookmark | null,
  _top: 0,
  _reset: null as ReturnType<typeof setTimeout> | null,
  navSolid: false,
  scrollStep: 0,
  scrollTarget: 0,
  animated: false,
  renderList: true,
};

interface ScrollView {
  data: typeof scrollData;
  setData(patch: Partial<typeof scrollData>, done?: () => void): void;
  createSelectorQuery(): WechatMiniprogram.SelectorQuery;
}

function cancelReset(view: ScrollView) {
  if (view.data._reset !== null) clearTimeout(view.data._reset);
  view.data._reset = null;
}

function record(view: ScrollView, top: number) {
  if (view.data._reset !== null && top > 0) return;
  cancelReset(view);
  view.data._top = Math.max(0, top);
  const scrollStep = Math.max(0, Math.min(6, Math.ceil((top - 4) / 4)));
  const navSolid = top > 10;
  if (navSolid !== view.data.navSolid || scrollStep !== view.data.scrollStep) {
    view.setData({ navSolid, scrollStep });
  }
}

function syncViewport(view: ScrollView) {
  const previous = view.data._top;
  const turn = view.data._turn;
  view.createSelectorQuery().select('.tab-scroll').scrollOffset(res => {
    if (res && view.data._active && turn === view.data._turn && previous === view.data._top) record(view, res.scrollTop);
  }).exec();
}

interface Bookmark {
  index: number;
  id: string;
  top: number;
}

type Entry = { id: string } | { bouquetId: string };
interface ListView extends ScrollView {
  onReachBottom(): Promise<void>;
  entries(): readonly Entry[];
  discardEntries(): void;
  headerBottom(): number;
}

function entryId(entry: Entry) {
  return 'id' in entry ? entry.id : entry.bouquetId;
}

// 只在系统告警时测量已闲置长列表。不在滚动热路径查询节点或复制卡片数据。
function releaseList(view: ListView) {
  const data = view.data;
  if (data._active || !data.renderList) return;
  const rows = view.entries();
  const turn = data._turn;
  const hide = () => view.setData({ renderList: false, animated: false, scrollTarget: 0 });
  if (rows.length <= 24 || Date.now() - data._idleSince < 60000) {
    hide();
    return;
  }
  view.createSelectorQuery().selectAll('.tab-entry').boundingClientRect(result => {
    if (data._active || data._turn !== turn || !data.renderList) return;
    const rects: WechatMiniprogram.BoundingClientRectCallbackResult[] = Array.isArray(result) ? result : [];
    const index = rects.findIndex(rect => rect.bottom > view.headerBottom());
    if (rows[index] && rows === view.entries()) {
      data._bookmark = { index, id: entryId(rows[index]), top: rects[index].top };
      view.discardEntries();
    }
    hide();
  }).exec();
}

async function restoreList(view: ListView, turn: number) {
  const { _bookmark: bookmark } = view.data;
  if (!bookmark) return;
  const current = () => view.data._active && view.data._turn === turn && view.data._bookmark === bookmark;
  // 按原批次补至锚点后一屏。失败、无游标或切走时立即停止。
  while (current() && view.entries().length < bookmark.index + 12) {
    const size = view.entries().length;
    if (!size) break;
    await view.onReachBottom();
    if (view.entries().length <= size) break;
  }
  if (!current()) return;
  view.setData({ renderList: true, animated: false }, () => {
    if (!current()) return;
    const index = view.entries().findIndex(entry => entryId(entry) === bookmark.id);
    view.createSelectorQuery().selectAll('.tab-entry').boundingClientRect(result => {
      if (!current()) return;
      view.data._bookmark = null;
      const rect: WechatMiniprogram.BoundingClientRectCallbackResult | undefined = Array.isArray(result) ? result[index] : undefined;
      const top = rect ? Math.max(0, rect.top - bookmark.top) : view.data._top;
      record(view, top);
      view.setData({ scrollTarget: top });
    }).exec();
  });
}

export const scrollMethods = {
  resumeScroll(this: ScrollView) {
    this.data._active = true;
    this.data._turn++;
    if (this.data._bookmark) return;
    if (!this.data.renderList) {
      const top = this.data._top;
      this.setData({ renderList: true, animated: false }, () => this.setData({ scrollTarget: top }));
    } else {
      syncViewport(this);
    }
  },

  deactivate(this: ScrollView) {
    this.data._active = false;
    this.data._idleSince = Date.now();
    cancelReset(this);
  },

  releaseNodes(this: ListView) { releaseList(this); },
  restoreEntries(this: ListView, turn: number) { return restoreList(this, turn); },

  onScroll(this: ScrollView, { detail }: WechatMiniprogram.CustomEvent<{ scrollTop: number }>) {
    if (this.data._active && !this.data._bookmark) record(this, detail.scrollTop);
  },

  resetScroll(this: ScrollView, animated = true) {
    if (this.data._bookmark) {
      this.data._bookmark = null;
      this.setData({ renderList: true });
    }
    const top = this.data._top;
    record(this, 0);
    if (!top) return;
    // scroll-top 不会随手势反写。先对齐当前值，再单独提交 0，保证连续回顶也生效。
    this.setData({ scrollTarget: top, animated: false }, () => {
      this.setData({ scrollTarget: 0, animated });
    });
    this.data._reset = setTimeout(() => {
      this.data._reset = null;
      if (this.data._active) syncViewport(this);
    }, 400);
  },
};
