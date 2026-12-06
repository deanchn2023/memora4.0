'use strict';

/**
 * 多媒体视频（Video）持久化
 *
 * 目录：
 *   userData/video/index.json                  ← 项目摘要索引（最多 100 条）
 *   userData/video/projects/<id>/project.json  ← 完整项目
 *   userData/video/projects/<id>/outputs/      ← 成片与失败日志（后续任务写入）
 *
 * 本模块不依赖 electron；userData 由调用方经 getter 在每次文件操作时获取。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { normalizeOptions, optionsOf } = require('./options');

const ID_RE = /^[0-9a-fA-F-]{36}$/;
const MAX_PROJECTS = 100;
const DEFAULT_PAGE_SIZE = 8;
const MAX_PAGE_SIZE = 50;
const MAX_TITLE = 200;
const MAX_STRING = 20000;
const MAX_ARRAY = 500;
const MAX_KEYS = 200;
const MAX_DEPTH = 8;

/** update/patch 允许写入的项目字段（id/createdAt/updatedAt 由内部维护） */
const PATCH_FIELDS = [
  'title',
  'step',
  'status',
  'source',
  'intake',
  'concepts',
  'assumptions',
  'selectedConceptId',
  'sample',
  'storyboard',
  'options',
  'brief',
  'session',
  'receipt',
  'messages',
  'activities',
  'artifacts',
  'qa',
  'outputs',
  'result',
  'versions',
  'decisions'
];

function assertId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    const err = new Error('项目 ID 非法');
    err.code = 'INVALID_ID';
    throw err;
  }
  return id;
}

function cleanTitle(value) {
  const title = String(value == null ? '' : value).trim().slice(0, MAX_TITLE);
  return title || '未命名视频';
}

function toStep(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 99) : 1;
}

/** 限制来自渲染层的任意结构：字符串长度、数组长度、对象键数与递归深度 */
function sanitize(value, depth = 0) {
  if (typeof value === 'string') return value.slice(0, MAX_STRING);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map((item) => sanitize(item, depth + 1));
  const out = {};
  for (const key of Object.keys(value).slice(0, MAX_KEYS)) out[key] = sanitize(value[key], depth + 1);
  return out;
}

function cleanPatch(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  for (const key of PATCH_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (key === 'title') out.title = cleanTitle(patch.title);
    else if (key === 'step') out.step = toStep(patch.step);
    else if (key === 'status') out.status = String(patch.status || '').trim().slice(0, 40) || 'draft';
    else if (key === 'selectedConceptId') out.selectedConceptId = String(patch.selectedConceptId || '').trim().slice(0, 100);
    else if (key === 'options') out.options = normalizeOptions(patch.options);
    else out[key] = sanitize(patch[key]);
  }
  return out;
}

function defaultProject(id, title, now) {
  return {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    step: 1,
    status: 'draft',
    source: { type: 'manual', root: '', files: [] },
    intake: { answers: {}, skipped: [] },
    concepts: [],
    assumptions: [],
    selectedConceptId: '',
    sample: null,
    storyboard: null,
    options: null,
    brief: null,
    session: null,
    receipt: null,
    messages: [],
    activities: [],
    artifacts: [],
    qa: null,
    outputs: [],
    result: null,
    versions: [],
    decisions: []
  };
}

function indexEntry(project) {
  const brief = project.brief && typeof project.brief === 'object' ? project.brief : {};
  const intake = project.intake && typeof project.intake === 'object' ? project.intake : {};
  const answers = intake.answers && typeof intake.answers === 'object' ? intake.answers : {};
  const source = project.source && typeof project.source === 'object' ? project.source : {};
  const root = Array.isArray(source.roots) && source.roots[0] ? source.roots[0] : null;
  const platformMatch = String(answers.platform || '').match(/(\d{1,3})\s*(秒|s)/i);
  const minutesMatch = String(answers.platform || '').match(/(\d{1,2})\s*(分钟|min)/i);
  const platformSeconds = platformMatch
    ? Number(platformMatch[1])
    : (minutesMatch ? Number(minutesMatch[1]) * 60 : 0);
  return {
    id: project.id,
    title: String(project.title || '').slice(0, MAX_TITLE),
    status: String(project.status || 'draft').slice(0, 40),
    step: toStep(project.step),
    sourceType: String(source.type || 'manual').slice(0, 40),
    sourceName: String((root && (root.name || root.path)) || source.name || '').slice(0, 200),
    platform: String(answers.platform || '').slice(0, 100),
    targetDuration: Number(project.targetDuration || brief.targetDuration || platformSeconds) || 0,
    ratio: project.options ? optionsOf(project).ratio : String(project.ratio || brief.ratio || answers.ratio || '').slice(0, 20),
    updatedAt: String(project.updatedAt || ''),
    hasOutput: Array.isArray(project.outputs) && project.outputs.length > 0
  };
}

function sortIndex(list) {
  return list.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

function createVideoStore({ getUserData } = {}) {
  function root() {
    const base = typeof getUserData === 'function' ? getUserData() : '';
    if (!base) throw new Error('userData 不可用');
    return path.join(base, 'video');
  }

  function indexFile() {
    return path.join(root(), 'index.json');
  }

  function projectDir(id) {
    return path.join(root(), 'projects', assertId(id));
  }

  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (_) { /* 忽略清理失败 */ }
      throw e;
    }
  }

  function readIndex() {
    const raw = readJson(indexFile(), []);
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const list = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.id !== 'string' || !ID_RE.test(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      list.push({
        id: item.id,
        title: String(item.title || '').slice(0, MAX_TITLE),
        status: String(item.status || 'draft').slice(0, 40),
        step: toStep(item.step),
        sourceType: String(item.sourceType || 'manual').slice(0, 40),
        sourceName: String(item.sourceName || '').slice(0, 200),
        platform: String(item.platform || '').slice(0, 100),
        targetDuration: Number(item.targetDuration) || 0,
        ratio: String(item.ratio || '').slice(0, 20),
        updatedAt: String(item.updatedAt || ''),
        hasOutput: !!item.hasOutput
      });
    }
    return sortIndex(list);
  }

  function writeIndex(list) {
    writeJson(indexFile(), sortIndex(list).slice(0, MAX_PROJECTS));
  }

  function ensure() {
    const dir = root();
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    if (!fs.existsSync(path.join(dir, 'index.json'))) writeJson(path.join(dir, 'index.json'), []);
    return dir;
  }

  function saveProject(project) {
    const id = assertId(project && project.id);
    const dir = projectDir(id);
    fs.mkdirSync(path.join(dir, 'outputs'), { recursive: true });
    writeJson(path.join(dir, 'project.json'), project);
    const next = readIndex().filter((item) => item.id !== id);
    next.push(indexEntry(project));
    writeIndex(next);
    return project;
  }

  function list({ keyword = '', page = 0, pageSize = DEFAULT_PAGE_SIZE } = {}) {
    ensure();
    const all = readIndex();
    const q = String(keyword || '').trim().toLowerCase();
    const filtered = q
      ? all.filter((p) => `${p.title} ${p.status} ${p.sourceType}`.toLowerCase().includes(q))
      : all;
    const size = Math.min(Math.max(Math.floor(Number(pageSize)) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    const current = Math.min(Math.max(Math.floor(Number(page)) || 0, 0), pages - 1);
    return {
      ok: true,
      projects: filtered.slice(current * size, current * size + size),
      total: filtered.length,
      page: current,
      pages
    };
  }

  function get(id) {
    const safe = assertId(id);
    const project = readJson(path.join(root(), 'projects', safe, 'project.json'), null);
    if (!project || typeof project !== 'object' || project.id !== safe) return null;
    return project;
  }

  /** 读取索引内全部可用项目（损坏的项目跳过），供启动恢复任务使用 */
  function listAllProjects() {
    ensure();
    const projects = [];
    for (const item of readIndex()) {
      const project = get(item.id);
      if (project) projects.push(project);
    }
    return projects;
  }

  function create({ title } = {}) {
    ensure();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    return saveProject(defaultProject(id, cleanTitle(title), now));
  }

  function update({ id, patch } = {}) {
    const safe = assertId(id);
    const current = get(safe);
    if (!current) return null;
    const next = {
      ...current,
      ...cleanPatch(patch),
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString()
    };
    return saveProject(next);
  }

  function remove(id) {
    const safe = assertId(id);
    fs.rmSync(projectDir(safe), { recursive: true, force: true });
    writeIndex(readIndex().filter((item) => item.id !== safe));
    return true;
  }

  function appendDecision(id, { action, detail } = {}) {
    const safe = assertId(id);
    const project = get(safe);
    if (!project) return null;
    const now = new Date().toISOString();
    const decisions = Array.isArray(project.decisions) ? project.decisions : [];
    decisions.push({
      action: String(action || '').trim().slice(0, 200),
      detail: sanitize(detail == null ? '' : detail),
      at: now
    });
    project.decisions = decisions;
    project.updatedAt = now;
    return saveProject(project);
  }

  function getProjectDir(id) {
    return projectDir(id);
  }

  return {
    list,
    get,
    listAllProjects,
    create,
    update,
    remove,
    appendDecision,
    getProjectDir,
    saveProject
  };
}

module.exports = {
  createVideoStore,
  PATCH_FIELDS
};
