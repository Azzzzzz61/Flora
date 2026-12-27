/**
 * 离线测试用文档数据库模拟驱动（忠实模拟 CloudBase runTransaction：
 * 事务内拒绝 where()，按 doc(_id) 原子隔离提交、失败全回滚）
 */
export function createMockCloudBaseDocClient() {
  const store = new Map();
  let txChain = Promise.resolve();

  function getColMap(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function makeCollectionHandle(backingMap, inTx) {
    return {
      doc(id) {
        return {
          async get() {
            const val = backingMap.get(id);
            return { data: val ? clone(val) : null };
          },
          async set(doc) {
            backingMap.set(id, clone({ ...doc, _id: id }));
            return { updated: 1 };
          },
          async remove() {
            const deleted = backingMap.delete(id) ? 1 : 0;
            return { deleted };
          },
        };
      },
      where() {
        if (inTx) {
          throw new Error('CloudBase document transaction forbids where() queries');
        }
        throw new Error('Use explicit indexed query helper outside transactions');
      },
    };
  }

  return {
    collection(name) {
      return makeCollectionHandle(getColMap(name), false);
    },
    async querySavedByOwner(owner) {
      const col = getColMap('saved_bouquets');
      const rows = [];
      for (const doc of col.values()) {
        if (doc._openid === owner) rows.push(clone(doc));
      }
      rows.sort((a, b) => {
        if (a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
        return a.bouquetId < b.bouquetId ? -1 : a.bouquetId > b.bouquetId ? 1 : 0;
      });
      return rows;
    },
    async runTransaction(fn) {
      const task = txChain.then(async () => {
        // 快照隔离：仅在 fn 成功时原子交换，异常全回滚
        const snapshot = new Map();
        for (const [colName, map] of store.entries()) {
          const copy = new Map();
          for (const [k, v] of map.entries()) copy.set(k, clone(v));
          snapshot.set(colName, copy);
        }
        const tx = {
          collection(name) {
            if (!snapshot.has(name)) snapshot.set(name, new Map());
            return makeCollectionHandle(snapshot.get(name), true);
          },
        };
        const result = await fn(tx);
        store.clear();
        for (const [colName, map] of snapshot.entries()) store.set(colName, map);
        return result;
      });
      txChain = task.catch(() => {});
      return task;
    },
  };
}
