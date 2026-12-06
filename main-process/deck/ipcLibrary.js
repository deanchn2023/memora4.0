'use strict';

/**
 * Deck 模板/个性化资源 IPC（粘贴模板、需求片段、品牌包）
 */

const fs = require('fs');
const path = require('path');
const { createSnippets } = require('./snippets');
const { createBrand } = require('./brand');
const { buildTemplateEntry } = require('./templateEdit');
const { normalizeLearnTargets } = require('./learnTargets');

const MAX_PPTX_BYTES = 120 * 1024 * 1024;

function libraryDefs({ store, jobs, getUserData, getAssetsRoot }) {
  let snippets = null;
  let brand = null;
  try {
    snippets = createSnippets({ getUserData });
    brand = createBrand({ getUserData, getAssetsRoot });
    if (brand) brand.ensureSeeded();
  } catch (e) {
    console.warn('[Deck] 个性化资源初始化失败:', e.message);
  }

  return [
    {
      channel: 'deck:import-template-from-path',
      fn: (_e, p) => {
        const raw = String((p && p.path) || '');
        if (!raw) return { ok: false, error: 'NO_FILE' };
        const file = path.resolve(raw);
        if (path.extname(file).toLowerCase() !== '.pptx') return { ok: false, error: 'NOT_PPTX' };
        try {
          const st = fs.statSync(file);
          if (!st.isFile()) return { ok: false, error: 'NOT_FILE' };
          if (st.size > MAX_PPTX_BYTES) return { ok: false, error: 'FILE_TOO_LARGE', message: '模板不能超过 120MB' };
        } catch (e) {
          return { ok: false, error: 'STAT_FAILED', message: e.message };
        }
        const job = jobs.enqueueAnalyze({
          sourcePath: file,
          sourceName: path.basename(file, path.extname(file)),
          learnTargets: normalizeLearnTargets(p && p.learnTargets)
        });
        return { ok: true, job };
      }
    },
    {
      channel: 'deck:update-template',
      fn: (_e, p) => {
        const id = String((p && p.id) || '');
        if (!id) return { ok: false, error: 'NO_ID' };
        const current = store.getTemplate(id);
        if (!current) return { ok: false, error: 'NOT_FOUND' };
        if (current.source !== 'uploaded') return { ok: false, error: 'BUILTIN_READONLY' };
        try {
          const built = buildTemplateEntry(current, p || {});
          if (!built.ok) return built;
          store.saveTemplate(built.entry);
          return { ok: true, template: store.getTemplate(id) };
        } catch (e) {
          return { ok: false, error: 'SAVE_FAILED', message: e.message };
        }
      }
    },
    {
      channel: 'deck:list-snippets',
      fn: () => ({
        ok: true,
        snippets: snippets ? snippets.list() : [],
        seeded: snippets ? snippets.isSeeded() : true
      })
    },
    {
      channel: 'deck:seed-snippets',
      fn: (_e, p) => {
        if (!snippets) return { ok: false, error: 'UNAVAILABLE' };
        return snippets.seed(p && p.entries);
      }
    },
    {
      channel: 'deck:save-snippet',
      fn: (_e, p) => {
        if (!snippets) return { ok: false, error: 'UNAVAILABLE' };
        return snippets.save({ id: String((p && p.id) || ''), name: p && p.name, text: p && p.text });
      }
    },
    {
      channel: 'deck:delete-snippet',
      fn: (_e, p) => {
        if (!snippets) return { ok: false, error: 'UNAVAILABLE' };
        return snippets.remove(String((p && p.id) || ''));
      }
    },
    {
      channel: 'deck:get-brand',
      fn: () => ({ ok: true, brand: brand ? brand.get() : null })
    },
    {
      channel: 'deck:save-brand',
      fn: (_e, p) => {
        if (!brand) return { ok: false, error: 'UNAVAILABLE' };
        return brand.save(p || {});
      }
    }
  ];
}

module.exports = { libraryDefs };
