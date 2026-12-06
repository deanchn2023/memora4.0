'use strict';

/**
 * DeckCraft 任务编排（主进程常驻）
 *
 * - 队列串行执行，避免多个 CLI 同时写同一模板/输出；
 * - 任务与进度落盘，离开页面或切换视图不中断；
 * - 进度来自工作目录 deck-progress.json（CLI 每步覆盖写入），并广播给所有窗口；
 * - 应用重启后未完成任务标记为 interrupted，可重新发起。
 */

const fs = require('fs');
const path = require('path');
const runner = require('../doubao-cli/runner');
const { buildAnalyzePrompt, buildOutlinePrompt, buildGeneratePrompt, resolveSkillDir } = require('./prompts');
const { normalizeSkill } = require('./skills');
const { publicJob } = require('./jobsView');
const { createProgressReader } = require('./progress');
const { createRecover } = require('./recover');
const { createJobPhase } = require('./jobPhase');
const { prepareWorkDir, copyMaterials, prepareFeedbackDecks, prepareBrand, prepareRegenBase, writeTokens } = require('./workdir');
const { createFinalizer } = require('./finalize');
const { createLearn } = require('./learn');
const session = require('./session');

const POLL_MS = 800;
const JOB_TIMEOUT = 30 * 60 * 1000;

function createDeckJobs({ store, getWindows, getNotebook, getUserData }) {
  const queue = [];
  const pollers = new Map();
  const canceledIds = new Set();
  const lastSig = new Map();
  let activeJobId = null;
  let retryTimer = null;

  function broadcast(job) {
    const payload = publicJob(job);
    let wins = [];
    try { wins = (getWindows && getWindows()) || []; } catch (_) { wins = []; }
    for (const win of wins) {
      try {
        if (win && !win.isDestroyed()) win.webContents.send('deck:job-progress', payload);
      } catch (_) { /* 窗口已关闭 */ }
    }
  }

  function persist(job) {
    try { store.saveJob(job); } catch (e) { console.error('[Deck] save job failed:', e.message); }
  }

  function sig(job) {
    return JSON.stringify({
      status: job.status, phase: job.phase, message: job.message,
      total: job.total, done: job.done, pages: job.pages,
      output: job.output, error: job.error
    });
  }

  function emit(job) {
    const s = sig(job);
    if (lastSig.get(job.id) === s) return;
    lastSig.set(job.id, s);
    broadcast(job);
  }

  function finish(job, status, extra = {}) {
    canceledIds.delete(job.id);
    Object.assign(job, extra, {
      status,
      finishedAt: Date.now(),
      phase: status === 'done' ? 'done' : status,
      updatedAt: Date.now()
    });
    if (status === 'done') job.error = null;
    persist(job);
    emit(job);
    if (pollers.has(job.id)) {
      clearInterval(pollers.get(job.id));
      pollers.delete(job.id);
    }
    if (activeJobId === job.id) activeJobId = null;
    pump();
  }

  function fail(job, code, message) {
    finish(job, 'failed', { error: { code: code || 'FAILED', message: message || '任务失败' } });
  }

  /** 用户已取消时优先落为 canceled，避免被后续失败分支覆盖 */
  function settleCanceled(job) {
    if (job.status === 'done') return false;
    if (canceledIds.has(job.id)) job.status = 'canceled';
    if (job.status !== 'canceled') return false;
    if (!job.finishedAt) finish(job, 'canceled', { message: '已取消' });
    return true;
  }

  const { readProgress, readMarkers } = createProgressReader({ store });

  /** 学习阶段等待用户确认时释放队列，不结束任务 */
  function release(job) {
    if (activeJobId === job.id) activeJobId = null;
    pump();
  }

  const learn = createLearn({
    store,
    persist,
    emit,
    finish,
    fail,
    release,
    settleCanceled,
    requeue,
    getNotebook,
    getUserData
  });

  const { finalize } = createFinalizer({ store, fail, finish, readProgress, applyTemplateLearn: (job, entry) => learn.applyTemplateLearn(job, entry) });

  /** 同一 job 原地重新入队：用于大纲转生成、单页精修等后续阶段 */
  function requeue(job) {
    Object.assign(job, {
      status: 'queued', phase: 'queued', message: '', done: 0, error: null,
      finishedAt: null, startedAt: null, agentTaskId: null, agentTaskDir: null
    });
    persist(job);
    queue.push(job);
    emit(job);
    pump();
  }

  const phase = createJobPhase({ store, requeue });

  /** 大纲写入后即可确认，无需等待 CLI 进程退出 */
  function outlineReady(job, found) {
    if (job.type !== 'outline' || job.outline) return false;
    const data = store.readJson(path.join(job.workDir || '', 'outline.json'), null);
    if (!data || !Array.isArray(data.pages) || data.pages.length < 3) return false;
    finalize(job, found || { stdout: '' });
    if (job.status === 'done' && job.agentTaskId) {
      try { runner.cancel(job.agentTaskId); } catch (_) { /* 已退出 */ }
    }
    return true;
  }

  function poll(job) {
    if (!job || job.status !== 'running' || !job.agentTaskId) return;
    const found = runner.getTask(job.agentTaskId);
    if (found) session.capture(job, `${found.stderr || ''}\n${found.stdout || ''}`);
    readProgress(job);
    readMarkers(job, found);
    if (job.total && job.pages.length) {
      const scope = Array.isArray(job.regenPages) && job.regenPages.length
        ? job.pages.filter((p) => job.regenPages.includes(Number(p.index)))
        : job.pages;
      job.done = Math.max(job.done, scope.filter((p) => p.status === 'done').length);
    }
    if (!job.message) {
      job.message = job.phase === 'assemble' ? '正在组装页面…' : '豆包正在处理…';
    }
    if (canceledIds.has(job.id)) job.status = 'canceled';
    persist(job);
    emit(job);
    if (outlineReady(job, found)) return;
    const running = found && found.running;
    if (!running) finalize(job, found);
  }

  function startPoll(job) {
    if (pollers.has(job.id)) clearInterval(pollers.get(job.id));
    const timer = setInterval(() => {
      try { poll(job); } catch (e) { console.error('[Deck] poll error:', e.message); }
    }, POLL_MS);
    if (timer.unref) timer.unref();
    pollers.set(job.id, timer);
  }

  async function runJob(job) {
    if (job.learning && job.learning.status === 'running') return learn.run(job);
    job.status = 'running';
    job.startedAt = Date.now();
    job.phase = job.type === 'analyze' ? 'analyze' : (job.type === 'outline' ? 'outline' : 'assemble');
    job.message = job.type === 'analyze'
      ? '正在拆解模板…'
      : (job.type === 'outline' ? '正在生成大纲…' : '正在按大纲组装…');
    let template = null;
    let tokensPath = '';
    let materials = [];
    try {
      prepareWorkDir(job);
      if (job.type === 'generate' || job.type === 'outline') {
        template = store.getTemplate(job.templateId);
        if (!template) throw new Error('模板不存在或已删除');
        materials = copyMaterials(job);
        if (job.type === 'generate') tokensPath = writeTokens(job, template, store);
      } else {
        const src = path.join(job.workDir, 'source.pptx');
        fs.copyFileSync(job.sourcePath, src);
        job.sourcePath = src;
      }
    } catch (e) {
      if (settleCanceled(job)) return;
      fail(job, 'PREPARE_FAILED', e.message);
      return;
    }
    if (settleCanceled(job)) return;

    const workDir = job.workDir;
    const outputPptx = path.join(workDir, 'output.pptx');
    let prompt;
    let brandAssets = null;
    let previousPath = '';
    try {
      if (job.type === 'generate') {
        try { fs.rmSync(path.join(workDir, 'output.pptx'), { force: true }); fs.rmSync(path.join(workDir, 'deck-progress.json'), { force: true }); } catch (_) { /* 清掉上一阶段产物与进度 */ }
        brandAssets = prepareBrand(job, job.brand);
        previousPath = prepareRegenBase(job);
      }
      prompt = job.type === 'analyze'
        ? buildAnalyzePrompt({
            workDir,
            sourcePath: job.sourcePath,
            outDir: path.join(workDir, 'template'),
            templateId: job.templateId,
            learnTargets: job.learnTargets || ['layout']
          })
        : (job.type === 'outline'
          ? buildOutlinePrompt({ workDir, job, template, materials, links: job.links || [] })
          : buildGeneratePrompt({
              workDir,
              job,
              template,
              templateAssets: {
                basePptx: template.basePptx ? path.join(store.templateDir(template.id), template.basePptx) : '',
                componentsDir: fs.existsSync(path.join(store.templateDir(template.id), 'components'))
                  ? path.join(store.templateDir(template.id), 'components')
                  : ''
              },
              tokensPath,
              materials,
              links: job.links || [],
              skill: job.skill || '',
              outline: job.outline || null,
              theme: job.theme || null,
              narrative: job.narrative || '',
              illustration: !!job.illustration,
              brand: brandAssets,
              regenPages: job.regenPages || [],
              regenNote: job.regenNote || '',
              previousPath,
              projectName: job.projectName || '',
              feedback: prepareFeedbackDecks(job, store.recentFeedback({ templateId: job.templateId, limit: 5 }))
            }));
      if (job.type === 'generate' && job.skill) prompt = `/${job.skill}\n${prompt}`;
      store.writeJson(path.join(workDir, 'prompt.json'), {
        prompt,
        skill: job.skill || '',
        links: job.links || [],
        outline: job.outline || null,
        regenPages: job.regenPages || []
      });
    } catch (e) {
      if (settleCanceled(job)) return;
      fail(job, 'PROMPT_FAILED', e.message);
      return;
    }

    persist(job);
    emit(job);

    let res;
    try {
      res = await runner.run({
        prompt,
        title: `${job.projectName || 'Memora · DeckCraft'} · ${job.templateName || (job.type === 'analyze' ? '模板拆解' : '生成')}`,
        cwd: workDir,
        source: 'deck',
        hidden: true,
        sessionId: job.doubaoSessionId || '',
        permissionMode: 'always_allow',
        timeoutMs: JOB_TIMEOUT
      });
    } catch (e) {
      if (job.status === 'done' || settleCanceled(job)) return;
      fail(job, 'SPAWN_FAILED', e.message);
      return;
    }

    if (job.status === 'done') return;
    if (settleCanceled(job)) return;

    if (!res || !res.ok) {
      if (res && res.error === 'BUSY') {
        job.status = 'queued';
        job.message = '豆包 CLI 正忙，稍后自动重试…';
        persist(job);
        emit(job);
        if (activeJobId === job.id) activeJobId = null;
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          queue.unshift(job);
          pump();
        }, 3000);
        return;
      }
      if (res && res.error === 'DOUBAO_CLI_NOT_FOUND') {
        fail(job, 'CLI_NOT_FOUND', '未找到 doubao 可执行文件，请先安装并登录豆包 CLI');
      } else {
        fail(job, (res && res.error) || 'RUN_FAILED', (res && res.hint) || (res && res.message) || '豆包 CLI 启动失败');
      }
      return;
    }

    job.agentTaskId = res.task && res.task.id;
    job.agentTaskDir = res.taskDir || null;
    persist(job);
    emit(job);
    startPoll(job);
  }

  function pump() {
    if (activeJobId) return;
    const next = queue.shift();
    if (!next) return;
    if (next.status !== 'queued') return pump();
    activeJobId = next.id;
    runJob(next).catch((e) => {
      console.error('[Deck] run job error:', e);
      fail(next, 'RUN_FAILED', e.message);
    });
  }

  function enqueueAnalyze({ sourcePath, sourceName, templateId, learnTargets }) {
    const job = store.createJobShell({
      type: 'analyze',
      templateId: templateId || store.newTemplateId(sourceName),
      templateName: sourceName,
      sourceName,
      pageCount: 1
    });
    job.sourcePath = sourcePath;
    job.learnTargets = Array.isArray(learnTargets) && learnTargets.length ? learnTargets : ['layout'];
    job.total = 1;
    persist(job);
    queue.push(job);
    emit(job);
    pump();
    return job;
  }

  function enqueueGenerate({ templateId, query, pageCount, pageCountSource, materials, links, skill, outline, title, theme, narrative, illustration, brand, regenPages, baseJobId, baseOutput }) {
    const template = store.getTemplate(templateId);
    if (!template) return { ok: false, error: 'TEMPLATE_NOT_FOUND' };
    const normalizedSkill = normalizeSkill(skill);
    if (normalizedSkill === null) return { ok: false, error: 'INVALID_SKILL' };
    const pages = outline && Array.isArray(outline.pages) ? outline.pages : [];
    const count = pages.length || pageCount || 12;
    const job = store.createJobShell({
      type: 'generate',
      templateId,
      templateName: template.name,
      query,
      pageCount: count,
      pageCountSource: pages.length ? 'outline' : (pageCountSource || 'default'),
      materials,
      links,
      skill: normalizedSkill,
      outline: outline || null,
      title: title || (outline && outline.title) || '',
      theme,
      narrative,
      illustration,
      brand,
      regenPages,
      baseJobId
    });
    job.baseOutput = baseOutput || '';
    job.materialPaths = (materials || []).map((m) => m.path).filter(Boolean);
    if (pages.length) {
      job.total = pages.length;
      job.pages = pages.map((p, i) => ({
        index: i + 1,
        title: String(p.title || ''),
        archetype: String(p.archetype || ''),
        renderMode: '',
        status: 'pending'
      }));
    } else if (Array.isArray(regenPages) && regenPages.length) {
      job.total = regenPages.length;
      job.pages = regenPages.map((index) => ({ index, title: '', archetype: '', renderMode: '', status: 'pending' }));
    }
    persist(job);
    queue.push(job);
    emit(job);
    pump();
    return { ok: true, job: publicJob(job) };
  }

  function enqueueOutline({ templateId, query, pageCount, pageCountSource, materials, links, skill, theme, narrative, illustration, brand }) {
    const template = store.getTemplate(templateId);
    if (!template) return { ok: false, error: 'TEMPLATE_NOT_FOUND' };
    const normalizedSkill = normalizeSkill(skill);
    if (normalizedSkill === null) return { ok: false, error: 'INVALID_SKILL' };
    const job = store.createJobShell({
      type: 'outline',
      templateId,
      templateName: template.name,
      query,
      pageCount,
      pageCountSource: pageCountSource || 'default',
      materials,
      links,
      skill: normalizedSkill,
      theme,
      narrative,
      illustration,
      brand
    });
    job.materialPaths = (materials || []).map((m) => m.path).filter(Boolean);
    job.total = 1;
    persist(job);
    queue.push(job);
    emit(job);
    pump();
    return { ok: true, job: publicJob(job) };
  }

  function cancel(jobId) {
    const job = store.getJob(jobId);
    if (!job) return { ok: false, error: 'NOT_FOUND' };
    if (job.status === 'queued' || job.status === 'waiting') {
      if (job.learning && job.learning.status === 'waiting') job.learning.status = 'canceled';
      const idx = queue.findIndex((j) => j.id === jobId);
      if (idx >= 0) queue.splice(idx, 1);
      finish(job, 'canceled', { message: '已取消' });
      return { ok: true, status: 'canceled' };
    }
    if (job.status === 'running') {
      canceledIds.add(job.id);
      job.status = 'canceled';
      job.message = '正在停止…';
      persist(job);
      emit(job);
      if (job.agentTaskId) runner.cancel(job.agentTaskId);
      return { ok: true, status: 'canceling' };
    }
    return { ok: true, status: job.status };
  }

  const recover = createRecover({ store, persist });

  runner.onEvent((ev) => {
    if (!ev || ev.type !== 'finished' || !ev.task) return;
    const job = store.listJobs(100).find((j) => j.agentTaskId === ev.task.id);
    if (!job) return;
    const found = runner.getTask(ev.task.id) || { stdout: '' };
    session.capture(job, `${found.stderr || ''}\n${found.stdout || ''}`);
    if (job.status === 'running' || job.status === 'canceled') finalize(job, found);
  });

  return {
    recover,
    list: (limit = 20) => store.listJobs(limit).map(publicJob),
    search: (params) => {
      const r = store.searchJobs(params || {});
      return { ...r, jobs: r.jobs.map(publicJob) };
    },
    get: (id) => publicJob(store.getJob(id)),
    enqueueAnalyze,
    enqueueOutline,
    enqueueGenerate,
    confirmOutline: phase.confirmOutline,
    revise: phase.revise,
    startLearning: (jobId, payload) => learn.start(store.getJob(jobId), payload || {}),
    continueLearning: (jobId, payload) => learn.continue(store.getJob(jobId), payload || {}),
    stopLearning: (jobId) => learn.stop(store.getJob(jobId)),
    cancel,
    skillDir: resolveSkillDir
  };
}

module.exports = { createDeckJobs };
