'use strict';

/**
 * 单根增量索引（主进程）
 *
 * doclibStore.scan() 会重扫并重哈希全部根；豆包任务归档只需要索引
 * DoubaoWork 一个根，因此复用 store 的 walkDir/_upsertPath 做窄范围索引，
 * 避免大文档库在每次任务归档时全量重算。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { classify } = require('./doclibStore');

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (d) => h.update(d));
    stream.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * 把 rootPath 加入索引根（若不存在）并只扫描该根。
 * @param {import('./doclibStore').DoclibStore} store
 * @param {string} rootPath
 */
async function indexRoot(store, rootPath) {
  const resolved = path.resolve(rootPath);
  let root = store.listRoots().find((r) => path.resolve(r.path) === resolved);
  if (!root) {
    const added = store.addRoot(resolved);
    root = added.root;
  }
  if (!root) throw new Error('无法建立索引根: ' + resolved);

  const files = store.walkDir(resolved);
  let indexed = 0;
  for (const f of files) {
    let hash;
    try {
      hash = await hashFile(f.fullPath);
    } catch (e) {
      continue;
    }
    store._upsertPath({
      hash,
      name: f.name,
      size: f.size,
      mtime: f.mtime,
      type: classify(f.ext),
      path: f.fullPath,
      source: { kind: 'scan', rootKey: root.key, rootName: root.name, rel: f.rel },
    });
    indexed++;
  }

  store.data.lastScanned = new Date().toISOString();
  store._save();
  return { root, indexed, total: files.length };
}

module.exports = { indexRoot };
