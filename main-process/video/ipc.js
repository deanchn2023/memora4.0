'use strict';

/**
 * 多媒体视频 IPC（video:*）
 *
 * 项目数据层：能力状态占位 + 项目 CRUD；
 * 代码材料：选择/扫描/读取（codeScan.js）；
 * LLM 中间产物：方案提案 / 小样 / 分镜 / 单镜重写（llm.js）。
 * 所有 handler 捕获异常，只向渲染层返回 { ok:false, error:{ code, message } }。
 */

const { ipcMain, dialog, shell } = require('electron');
const { createVideoStore, PATCH_FIELDS } = require('./store');
const codeScan = require('./codeScan');
const materials = require('./materials');
const { createVideoLlm } = require('./llm');
const { createArkClient } = require('./arkSessions');
const briefBuilder = require('./brief');
const download = require('./download');
const { createProduction } = require('./production');
const { createQa } = require('./qa');
const { registerProduction } = require('./ipcProduction');
const { registerMaterialIpc } = require('./ipcMaterials');

const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const MAX_TITLE = 200;
const PATCH_ALLOWED = new Set(PATCH_FIELDS);
const CHANNELS = [
  'video:status',
  'video:list-projects',
  'video:get-project',
  'video:create-project',
  'video:update-project',
  'video:delete-project',
  'video:pick-code',
  'video:scan-code',
  'video:pick-materials',
  'video:pick-revision-docs',
  'video:add-material-paths',
  'video:parse-materials',
  'video:generate-concepts',
  'video:generate-requirement',
  'video:generate-sample',
  'video:confirm-sample',
  'video:generate-storyboard',
  'video:regenerate-scene',
  'video:confirm-storyboard'
];

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readPayload(payload) {
  if (payload === undefined || payload === null) return {};
  return isPlainObject(payload) ? payload : null;
}

function cleanTitle(value) {
  if (value === undefined || value === null) return '未命名视频';
  if (typeof value !== 'string') return null;
  return value.trim().slice(0, MAX_TITLE) || '未命名视频';
}

function answerText(project, key) {
  const answers = project && project.intake && project.intake.answers;
  const value = answers && answers[key];
  return typeof value === 'string' ? value.trim() : '';
}

function sceneNarration(scene) {
  return scene && typeof scene.narration === 'string' ? scene.narration.trim() : '';
}

/** 只把白名单字段传给 store，非法类型在此丢弃 */
function cleanPatch(patch) {
  const out = {};
  for (const key of Object.keys(patch)) {
    if (!PATCH_ALLOWED.has(key)) continue;
    if (key === 'title' && typeof patch[key] !== 'string') continue;
    out[key] = patch[key];
  }
  return out;
}

function register(ctx = {}) {
  const { getUserData, getMainWindow, getWindows, log } = ctx;
  const logger = log && typeof log.error === 'function' ? log : console;
  const store = createVideoStore({ getUserData });
  const llm = createVideoLlm({ callAI: ctx.callAI, log: logger });
  const ark = createArkClient({
    getProviderConfig: ctx.getProviderConfig,
    getBuiltinApiConfig: ctx.getBuiltinApiConfig,
    log: logger
  });

  // 广播只发精简任务信息；窗口列表每次调用时获取，不做加载期快照。
  function broadcast(job) {
    let wins = [];
    try { wins = (getWindows && getWindows()) || []; } catch (_) { wins = []; }
    for (const win of wins) {
      try {
        if (win && !win.isDestroyed()) win.webContents.send('video:job-progress', job);
      } catch (_) { /* 窗口已关闭 */ }
    }
  }

  const production = createProduction({
    store,
    ark,
    briefBuilder,
    download,
    broadcast,
    log: logger
  });
  const qa = createQa({ store });
  const disposeProductionIpc = registerProduction({
    ipcMain,
    store,
    production,
    shell,
    qa,
    dialog: dialog || require('electron').dialog,
    getMainWindow,
    log: logger
  });

  function handle(channel, fn) {
    ipcMain.handle(channel, async (_event, payload) => {
      try {
        return await fn(payload);
      } catch (e) {
        if (e && e.code === 'INVALID_ID') return fail('INVALID_ID', '项目 ID 非法');
        logger.error(`[Video] ${channel} 失败:`, e && e.message ? e.message : e);
        return fail((e && e.code) || 'INTERNAL', '视频操作失败，请稍后重试');
      }
    });
  }

  /** 需求描述 + 新素材摘要 + 旧项目代码材料 */
  function buildMaterials(project) {
    const source = project && project.source && typeof project.source === 'object' ? project.source : {};
    const legacyFiles = Array.isArray(source.files) ? source.files : [];
    const legacy = codeScan.readMaterials(legacyFiles, { log: (msg) => logger.error(msg) })
      .map((item) => ({ name: item.name, path: item.path, text: item.text, truncated: item.truncated }));
    return materials.collect(project).concat(legacy);
  }

  function findConcept(project, conceptId) {
    const concepts = Array.isArray(project.concepts) ? project.concepts : [];
    const wanted = String(conceptId || '').trim()
      ? String(conceptId).trim()
      : String(project.selectedConceptId || '').trim();
    if (!wanted) return null;
    return concepts.find((item) => item && String(item.id) === wanted) || null;
  }

  function decision(id, action, detail) {
    return store.appendDecision(id, { action, detail: detail || '' });
  }

  handle('video:status', () => {
    const info = ark.describe();
    return {
      ok: true,
      keyConfigured: !!info.configured,
      keySource: info.source || '',
      baseUrl: info.baseUrl || DEFAULT_BASE_URL,
      jobs: production.listActive()
    };
  });

  handle('video:list-projects', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (p.keyword !== undefined && typeof p.keyword !== 'string') {
      return fail('INVALID_PAYLOAD', '关键词格式不正确');
    }
    if (p.page !== undefined && !Number.isFinite(Number(p.page))) {
      return fail('INVALID_PAYLOAD', '页码格式不正确');
    }
    if (p.pageSize !== undefined && !Number.isFinite(Number(p.pageSize))) {
      return fail('INVALID_PAYLOAD', '分页大小格式不正确');
    }
    return store.list({ keyword: p.keyword || '', page: p.page, pageSize: p.pageSize });
  });

  handle('video:get-project', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    return { ok: true, project };
  });

  handle('video:create-project', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const title = cleanTitle(p.title);
    if (title === null) return fail('INVALID_PAYLOAD', '标题必须为字符串');
    return { ok: true, project: store.create({ title }) };
  });

  handle('video:update-project', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (!isPlainObject(p.patch)) return fail('INVALID_PATCH', '更新内容必须是对象');
    const project = store.update({ id: p.id, patch: cleanPatch(p.patch) });
    if (!project) return fail('NOT_FOUND', '项目不存在');
    return { ok: true, project };
  });

  handle('video:delete-project', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (!store.get(p.id)) return fail('NOT_FOUND', '项目不存在');
    store.remove(p.id);
    return { ok: true };
  });

  /* ---- 代码材料扫描 ---- */

  handle('video:pick-code', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const mode = p.mode === 'files' ? 'files' : 'dir';
    let picked;
    try {
      picked = await codeScan.pickPaths({ dialog, mode });
    } catch (e) {
      logger.error('[Video] 选择代码失败:', (e && e.name) || 'Error');
      return fail('DIALOG_UNAVAILABLE', '无法打开文件选择器');
    }
    if (!picked || picked.canceled) return { ok: true, canceled: true };
    const result = codeScan.scan(picked.paths);
    return { ok: true, ...result };
  });

  handle('video:scan-code', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const paths = Array.isArray(p.paths)
      ? p.paths.filter((item) => typeof item === 'string' && item.trim()).slice(0, 20)
      : [];
    if (!paths.length) return fail('INVALID_PAYLOAD', '请提供要扫描的路径');
    const result = codeScan.scan(paths);
    return { ok: true, ...result };
  });

  /* ---- 需求素材（文档 / 图片 / 视频 / 音频） ---- */
  registerMaterialIpc({ handle, dialog, store, getUserData, logger, fail, readPayload });

  handle('video:parse-materials', async (payload) => {
    const p = readPayload(payload);
    if (!p || !p.id) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const result = await materials.parseProject({
      store,
      id: p.id,
      runWorker: ctx.runMaterialTurn,
      extractIntake: (project, digest) => llm.generateIntake(project, digest),
      log: logger
    });
    if (!result.ok) return fail(result.error.code, result.error.message);
    return { ok: true, project: result.project, warnings: result.warnings || [] };
  });

  /* ---- LLM 中间产物 ---- */

  handle('video:generate-requirement', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const tag = String(p.tag || '').trim().slice(0, 80);
    const action = p.action === 'remove' ? 'remove' : p.action === 'optimize' ? 'optimize' : 'add';
    if (action !== 'optimize' && !tag) return fail('INVALID_PAYLOAD', '缺少主题标签');
    const tags = {};
    const suppliedTags = p.tags && typeof p.tags === 'object' ? p.tags : {};
    const answers = {};
    const supplied = p.answers && typeof p.answers === 'object' ? p.answers : null;
    for (const key of ['purpose', 'audience', 'platform', 'style', 'takeaway']) {
      const tagValue = suppliedTags[key];
      if (typeof tagValue === 'string' && tagValue.trim()) tags[key] = tagValue.trim().slice(0, 200);
      const value = supplied ? supplied[key] : answerText(project, key);
      if (typeof value === 'string' && value.trim()) answers[key] = value.trim().slice(0, 500);
    }
    const description = typeof p.description === 'string' ? p.description.trim().slice(0, 20000) : '';
    const clone = Object.assign({}, project, {
      intake: Object.assign({}, project.intake, { answers }),
      source: Object.assign({}, project.source || {}, typeof p.description === 'string' ? { pastedText: description } : {})
    });
    const result = await llm.generateRequirement(clone, tag, { tags, action });
    if (!result.ok) return fail(result.error.code, result.error.message);
    const source = Object.assign({}, project.source || {}, { pastedText: result.text });
    const updated = store.update({ id: project.id, patch: { source } });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    store.appendDecision(project.id, { action: action === 'optimize' ? 'AI 优化需求' : action === 'remove' ? '移除标签并合并需求' : '合并需求描述', detail: tag || '当前需求' });
    return { ok: true, text: result.text, conflicts: result.conflicts || [], project: updated };
  });

  handle('video:generate-concepts', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const src = project.source && typeof project.source === 'object' ? project.source : {};
    const hasBrief = answerText(project, 'purpose') && answerText(project, 'audience');
    const hasSource = typeof src.pastedText === 'string' && src.pastedText.trim()
      || (Array.isArray(src.materials) && src.materials.length)
      || (Array.isArray(src.links) && src.links.length)
      || (Array.isArray(src.files) && src.files.length);
    if (!hasBrief && !hasSource) {
      return fail('NO_INTAKE', '请先填写需求描述或添加素材');
    }
    const result = await llm.generateConcepts(project, buildMaterials(project));
    if (!result.ok) return fail(result.error.code, result.error.message);
    const updated = store.update({
      id: project.id,
      patch: {
        concepts: result.concepts,
        assumptions: result.assumptions,
        step: 2,
        status: 'draft'
      }
    });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const detail = result.concepts.map((item) => `${item.id} ${item.title}`).join('；');
    const finalProject = decision(project.id, '生成方案提案', detail) || updated;
    return { ok: true, concepts: result.concepts, assumptions: result.assumptions, project: finalProject };
  });

  handle('video:generate-sample', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const concept = findConcept(project, p.conceptId);
    if (!concept) return fail('NO_CONCEPT', '请先选择或生成视频方案');
    const result = await llm.generateSample(project, concept, buildMaterials(project));
    if (!result.ok) return fail(result.error.code, result.error.message);
    const updated = store.update({
      id: project.id,
      patch: {
        sample: result.sample,
        selectedConceptId: String(concept.id || ''),
        step: 3
      }
    });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const finalProject = decision(project.id, '生成小样', `${concept.id || ''} ${concept.title || ''}`.trim()) || updated;
    return { ok: true, sample: result.sample, project: finalProject };
  });

  handle('video:confirm-sample', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const sample = project.sample;
    if (!sample || !sample.scene || !sceneNarration(sample.scene)) {
      return fail('NO_SAMPLE', '请先生成包含旁白的小样');
    }
    const confirmed = Object.assign({}, sample, { confirmedAt: new Date().toISOString() });
    const updated = store.update({ id: project.id, patch: { step: 4, sample: confirmed } });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const finalProject = decision(project.id, '确认小样', String(sample.title || '')) || updated;
    return { ok: true, project: finalProject };
  });

  handle('video:generate-storyboard', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const sample = project.sample;
    if (!sample || !sample.scene || !sceneNarration(sample.scene)) {
      return fail('NO_SAMPLE', '请先确认小样');
    }
    const concept = findConcept(project, '') || null;
    const result = await llm.generateStoryboard(project, concept, sample, buildMaterials(project));
    if (!result.ok) return fail(result.error.code, result.error.message);
    const updated = store.update({ id: project.id, patch: { storyboard: result.storyboard, step: 4 } });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const detail = `${result.storyboard.scenes.length} 镜 · ${result.storyboard.totalDurationSec} 秒`;
    const finalProject = decision(project.id, '生成分镜脚本', detail) || updated;
    return { ok: true, storyboard: result.storyboard, project: finalProject };
  });

  handle('video:regenerate-scene', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const storyboard = project.storyboard;
    const scenes = Array.isArray(storyboard && storyboard.scenes) ? storyboard.scenes : [];
    const sceneId = Number(p.sceneId);
    if (!Number.isFinite(sceneId)) return fail('INVALID_PAYLOAD', '镜头 ID 格式不正确');
    const index = scenes.findIndex((item) => item && Number(item.id) === sceneId);
    if (index < 0) return fail('SCENE_NOT_FOUND', '分镜不存在');
    const note = typeof p.note === 'string' ? p.note.trim().slice(0, 500) : '';
    const result = await llm.regenerateScene(project, scenes[index], note, buildMaterials(project));
    if (!result.ok) return fail(result.error.code, result.error.message);
    const nextScenes = scenes.slice();
    nextScenes[index] = result.scene;
    const totalDurationSec = nextScenes.reduce((sum, item) => sum + (Number(item && item.durationSec) || 0), 0);
    const nextStoryboard = {
      ...storyboard,
      scenes: nextScenes,
      totalDurationSec,
      warnings: Array.isArray(storyboard.warnings) ? storyboard.warnings : []
    };
    const updated = store.update({ id: project.id, patch: { storyboard: nextStoryboard } });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const finalProject = decision(project.id, `重写第 ${sceneId} 镜`, note || result.scene.title) || updated;
    return { ok: true, scene: result.scene, storyboard: nextStoryboard, project: finalProject };
  });

  handle('video:confirm-storyboard', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const storyboard = project.storyboard;
    const scenes = Array.isArray(storyboard && storyboard.scenes) ? storyboard.scenes : [];
    if (!scenes.length) return fail('INVALID_STORYBOARD', '分镜为空，请先生成分镜脚本');
    for (const scene of scenes) {
      if (!sceneNarration(scene)) {
        return fail('INVALID_STORYBOARD', `第 ${(scene && scene.id) || '?'} 镜旁白为空`);
      }
    }
    const total = scenes.reduce((sum, item) => sum + (Number(item && item.durationSec) || 0), 0);
    if (!(total > 0)) return fail('INVALID_STORYBOARD', '分镜总时长必须大于 0');
    const updated = store.update({ id: project.id, patch: { step: 5 } });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const finalProject = decision(project.id, '确认分镜脚本', `${scenes.length} 镜 · ${total} 秒`) || updated;
    return { ok: true, project: finalProject };
  });

  // 启动后恢复已有会话的轮询（不阻塞注册；creating/create_unknown 不自动重试）
  const recoverTimer = setTimeout(() => {
    try { production.recover(); } catch (e) {
      logger.error('[Video] 恢复制作任务失败:', e && e.message ? e.message : e);
    }
  }, 1500);
  if (recoverTimer && typeof recoverTimer.unref === 'function') recoverTimer.unref();

  return function dispose() {
    try { disposeProductionIpc(); } catch (_) { /* ignore */ }
    try { production.dispose(); } catch (_) { /* ignore */ }
    try { clearTimeout(recoverTimer); } catch (_) { /* ignore */ }
    for (const channel of CHANNELS) {
      try { ipcMain.removeHandler(channel); } catch (_) { /* ignore */ }
    }
  };
}

module.exports = { register };
