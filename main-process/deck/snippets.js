'use strict';

/**
 * 需求片段库（userData/deck/snippets.json）
 *
 * 首次初始化时把内置需求模板写入片段库，之后可在 DeckCraft 首页编辑；
 * 内置模板与自定义片段共用同一列表，用 kind=preset 区分。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_SNIPPETS = 100;
const MAX_TEXT = 4000;
const SEED_VERSION = 1;

function createSnippets({ getUserData }) {
  function root() {
    const base = getUserData && getUserData();
    if (!base) throw new Error('userData 不可用');
    return path.join(base, 'deck');
  }

  function file() {
    return path.join(root(), 'snippets.json');
  }

  function marker() {
    return path.join(root(), 'snippets.seeded.json');
  }

  function readAll() {
    try {
      const list = JSON.parse(fs.readFileSync(file(), 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function writeAll(list) {
    fs.mkdirSync(root(), { recursive: true });
    const tmp = `${file()}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, file());
  }

  function list() {
    return readAll().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function isSeeded() {
    try {
      return fs.existsSync(marker());
    } catch (_) {
      return false;
    }
  }

  /** 把内置需求模板一次性写入片段库，保留用户已有片段；删除后不会再次生成 */
  function seed(entries) {
    if (isSeeded()) return { ok: true, seeded: true, snippets: list() };
    const incoming = (Array.isArray(entries) ? entries : [])
      .map((entry, idx) => ({
        presetKey: String((entry && entry.presetKey) || '').trim().slice(0, 40),
        name: String((entry && entry.name) || '').trim().slice(0, 40),
        text: String((entry && entry.text) || '').trim().slice(0, MAX_TEXT),
        order: Number.isFinite(Number(entry && entry.order)) ? Number(entry.order) : idx
      }))
      .filter((entry) => entry.presetKey && entry.text);
    if (!incoming.length) return { ok: false, error: 'EMPTY_PRESETS' };

    const all = readAll();
    const now = Date.now();
    incoming.forEach((entry) => {
      const id = `preset_${entry.presetKey}`;
      if (all.some((s) => s && s.id === id)) return;
      all.push({
        id,
        presetKey: entry.presetKey,
        kind: 'preset',
        order: entry.order,
        name: entry.name || entry.presetKey,
        text: entry.text,
        createdAt: now + entry.order,
        updatedAt: now + entry.order
      });
    });
    writeAll(all.slice(0, MAX_SNIPPETS));
    fs.writeFileSync(marker(), JSON.stringify({ version: SEED_VERSION, seededAt: now }, null, 2), 'utf8');
    return { ok: true, seeded: true, snippets: list() };
  }

  function save(payload) {
    const name = String((payload && payload.name) || '').trim().slice(0, 40);
    const text = String((payload && payload.text) || '').trim().slice(0, MAX_TEXT);
    if (!text) return { ok: false, error: 'EMPTY_TEXT' };
    const all = readAll();
    const id = String((payload && payload.id) || '') ||
      `snip_${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
    const prev = all.find((s) => s && s.id === id);
    const item = {
      id,
      name: name || `片段 ${all.length + 1}`,
      text,
      kind: 'custom',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    if (prev) {
      item.createdAt = prev.createdAt || item.createdAt;
      item.kind = prev.kind || 'custom';
      if (prev.presetKey) item.presetKey = prev.presetKey;
      if (prev.order !== undefined) item.order = prev.order;
      const idx = all.indexOf(prev);
      all[idx] = item;
    } else {
      all.unshift(item);
    }
    writeAll(all.slice(0, MAX_SNIPPETS));
    return { ok: true, snippet: item, snippets: list() };
  }

  function remove(id) {
    const target = String(id || '');
    if (!target) return { ok: false, error: 'NO_ID' };
    const all = readAll();
    const next = all.filter((s) => s && s.id !== target);
    if (next.length === all.length) return { ok: false, error: 'NOT_FOUND' };
    writeAll(next);
    return { ok: true, snippets: list() };
  }

  return { list, seed, save, remove, isSeeded };
}

module.exports = { createSnippets };
