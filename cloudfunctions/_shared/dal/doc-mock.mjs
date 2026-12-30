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

  function makeCollectionHandle(backingMap, inTx, dirty, name) {
    return {
      doc(id) {
        return {
          async get() {
            const val = backingMap.get(id);
            return { data: val ? clone(val) : null };
          },
          async set(doc) {
            dirty?.add(id);
            backingMap.set(id, clone({ ...doc, _id: id }));
            return { updated: 1 };
          },
          async remove() {
            dirty?.add(id);
            const deleted = backingMap.delete(id) ? 1 : 0;
            return { deleted };
          },
        };
      },
      where(filters) {
        if (inTx) {
          throw new Error('CloudBase document transaction forbids where() queries');
        }
        if (name !== 'user_feedback') throw new Error('Use explicit indexed query helper outside transactions');
        const rows = [...backingMap.values()].filter(row =>
          Object.entries(filters).every(([key, val]) => row[key] === val));
        const sort = [];
        let start = 0, size = 100;
        return {
          orderBy(key, direction) { sort.push([key, direction]); return this; },
          skip(n) { start = n; return this; },
          limit(n) { size = n; return this; },
          async count() { return { total: rows.length }; },
          async get() {
            for (const [key, direction] of sort.reverse()) {
              rows.sort((a, b) => a[key].localeCompare(b[key]) * (direction === 'desc' ? -1 : 1));
            }
            return { data: clone(rows.slice(start, start + size)) };
          },
        };
      },
    };
  }

  return {
    collection(name) {
      return makeCollectionHandle(getColMap(name), false, null, name);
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
        // get/set 已深拷贝值。快照只复制索引，提交仅替换事务触及的键，
        // 避免覆盖同时完成的独立分片写入。
        const snapshot = new Map();
        const dirty = new Map();
        for (const [name, map] of store) snapshot.set(name, new Map(map));
        const tx = {
          collection(name) {
            if (!snapshot.has(name)) snapshot.set(name, new Map());
            if (!dirty.has(name)) dirty.set(name, new Set());
            return makeCollectionHandle(snapshot.get(name), true, dirty.get(name));
          },
        };
        const result = await fn(tx);
        for (const [name, ids] of dirty) {
          const target = getColMap(name);
          const values = snapshot.get(name);
          for (const id of ids) {
            if (values.has(id)) target.set(id, values.get(id));
            else target.delete(id);
          }
        }
        return result;
      });
      txChain = task.catch(() => {});
      return task;
    },
  };
}
