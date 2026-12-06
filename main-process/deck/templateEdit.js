'use strict';

/**
 * 我的模板元信息编辑：清洗渲染层提交的字段，保留拆解资产原样。
 */

const { composeDescription } = require('./templateProfile');

const HEX_RE = /^#[0-9a-f]{6}$/i;

function text(value, max) {
  return String(value === undefined || value === null ? '' : value).trim().slice(0, max);
}

function list(value, max, len) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[、,，;；\n]/);
  return raw.map((v) => text(v, len)).filter(Boolean).slice(0, max);
}

function num(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

function buildTemplateEntry(current, patch) {
  const base = { ...current };
  delete base.tokens;
  delete base.components;

  const name = text(patch.name !== undefined ? patch.name : base.name, 80);
  if (!name) return { ok: false, error: 'EMPTY_NAME' };

  base.name = name;
  base.styleTags = list(patch.styleTags !== undefined ? patch.styleTags : base.styleTags, 6, 24);
  base.scenarios = list(patch.scenarios !== undefined ? patch.scenarios : base.scenarios, 6, 60);
  const palette = patch.palette !== undefined ? patch.palette : base.palette;
  base.palette = (Array.isArray(palette) ? palette : [])
    .map((c) => text(c, 9).toUpperCase())
    .filter((c) => HEX_RE.test(c))
    .slice(0, 6);
  base.fonts = {
    ...(base.fonts || {}),
    heading: text(patch.fonts && patch.fonts.heading !== undefined ? patch.fonts.heading : (base.fonts || {}).heading, 80),
    body: text(patch.fonts && patch.fonts.body !== undefined ? patch.fonts.body : (base.fonts || {}).body, 80)
  };
  base.capacity = { ...(base.capacity || {}) };
  if (patch.capacity) {
    base.capacity.maxColumns = num(patch.capacity.maxColumns, 0, 50, base.capacity.maxColumns || 0);
    base.capacity.maxRows = num(patch.capacity.maxRows, 0, 50, base.capacity.maxRows || 0);
    base.capacity.maxCharsPerCell = num(patch.capacity.maxCharsPerCell, 0, 500, base.capacity.maxCharsPerCell || 0);
    if (patch.capacity.note !== undefined) base.capacity.note = text(patch.capacity.note, 200);
  }
  if (patch.aspect !== undefined) base.aspect = text(patch.aspect, 12) || base.aspect || '16:9';
  if (patch.slideCount !== undefined) base.slideCount = num(patch.slideCount, 0, 200, base.slideCount || 0);
  if (patch.dark !== undefined) base.dark = !!patch.dark;
  if (Array.isArray(patch.archetypes)) {
    const incoming = new Map(patch.archetypes.map((a) => [text(a && a.key, 40), a]));
    base.archetypes = (Array.isArray(base.archetypes) ? base.archetypes : []).map((a) => {
      const edit = incoming.get(text(a && a.key, 40));
      if (!edit) return a;
      return {
        ...a,
        label: text(edit.label !== undefined ? edit.label : a.label, 40) || a.label,
        whenToUse: text(edit.whenToUse !== undefined ? edit.whenToUse : a.whenToUse, 200)
      };
    });
  }
  const description = text(patch.description !== undefined ? patch.description : base.description, 2000);
  base.description = description || composeDescription(base);
  base.updatedAt = Date.now();
  return { ok: true, entry: base };
}

module.exports = { buildTemplateEntry };
