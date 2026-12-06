'use strict';

/**
 * 持续学习单轮执行：重新生成、豆包评估、学习日志与报告。
 * 由 learn.js 编排调用，避免主流程文件超限。
 */

const fs = require('fs');
const path = require('path');
const runner = require('../doubao-cli/runner');
const tasks = require('../doubao-cli/tasks');
const session = require('./session');
const { buildGeneratePrompt } = require('./prompts');
const { buildEvalPrompt, buildLearnNotes } = require('./learnPrompt');
const { prepareBrand, writeTokens } = require('./workdir');
const { normalizePages, mergePages } = require('./jobsView');

const JOB_TIMEOUT = 30 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseJson(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch (_) { return null; }
}

function strList(value, max) {
  return (Array.isArray(value) ? value : [])
    .map((v) => String(v || '').trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, max);
}

function createLearnRounds({ store, persist, emit, fail, settleCanceled }) {
  function learningDir(job) {
    const dir = path.join(store.jobDir(job.id), 'learning');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function roundDir(job, kind, n) {
    const dir = path.join(job.workDir || '', 'learning', `${kind}-r${n}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function appendLog(job, text) {
    try {
      const dir = learningDir(job);
      const file = path.join(dir, 'log.md');
      fs.appendFileSync(file, `${text}\n\n`, 'utf8');
      job.learning.logPath = file;
    } catch (e) {
      console.warn('[Deck] 写学习日志失败:', e.message);
    }
  }

  function stdoutOf(taskId) {
    try {
      const got = runner.getTask(taskId);
      if (!got || !got.taskDir) return '';
      return String(tasks.readOutputs(got.taskDir, 20000).stdout || '');
    } catch (_) {
      return '';
    }
  }

  function templateAssetsOf(template) {
    const dir = store.templateDir(template.id);
    return {
      basePptx: template.basePptx ? path.join(dir, template.basePptx) : '',
      componentsDir: fs.existsSync(path.join(dir, 'components')) ? path.join(dir, 'components') : ''
    };
  }

  async function runCli(job, { prompt, title, cwd }) {
    let last = null;
    for (let i = 0; i < 3; i += 1) {
      const res = await runner.run({
        prompt,
        title,
        cwd,
        source: 'deck',
        hidden: true,
        sessionId: job.doubaoSessionId || '',
        permissionMode: 'always_allow',
        timeoutMs: JOB_TIMEOUT
      });
      last = res;
      if (res && res.ok) break;
      if (!res || res.error !== 'BUSY') break;
      await sleep(3000);
    }
    if (!last || !last.ok) return last || { ok: false, error: 'RUN_FAILED' };
    job.agentTaskId = last.task && last.task.id;
    job.agentTaskDir = last.taskDir || null;
    persist(job);
    emit(job);
    const done = await runner.wait(last.task.id, JOB_TIMEOUT);
    const text = stdoutOf(last.task.id);
    session.capture(job, text);
    return { res: last, done, text };
  }

  function watchProgress(job, dir) {
    const timer = setInterval(() => {
      const p = store.readJson(path.join(dir, 'deck-progress.json'), null);
      if (!p || typeof p !== 'object') return;
      job.phase = 'learn_generate';
      if (p.message) job.message = String(p.message).slice(0, 240);
      if (Array.isArray(p.pages)) job.pages = mergePages(job.pages, normalizePages(p.pages));
      if (Number.isFinite(Number(p.total))) job.total = Math.max(1, Number(p.total));
      if (Number.isFinite(Number(p.done))) job.done = Math.min(job.total, Math.max(0, Number(p.done)));
      persist(job);
      emit(job);
    }, 1200);
    if (timer.unref) timer.unref();
    return timer;
  }

  async function generateRound(job, n, template) {
    const dir = roundDir(job, 'gen', n);
    const outputPptx = path.join(dir, 'output.pptx');
    try {
      fs.rmSync(outputPptx, { force: true });
      fs.rmSync(path.join(dir, 'deck-progress.json'), { force: true });
    } catch (_) { /* ignore */ }
    const proxy = { ...job, workDir: dir };
    let tokensPath = '';
    let prompt = '';
    try {
      tokensPath = writeTokens(proxy, template, store);
      const brand = prepareBrand(proxy, job.brand);
      prompt = buildGeneratePrompt({
        workDir: dir,
        job: proxy,
        template,
        templateAssets: templateAssetsOf(template),
        tokensPath,
        materials: job.materials || [],
        links: job.links || [],
        skill: job.skill || '',
        outline: job.outline || null,
        theme: job.theme || null,
        narrative: job.narrative || '',
        illustration: !!job.illustration,
        brand,
        regenPages: [],
        regenNote: '',
        previousPath: '',
        projectName: job.projectName || '',
        feedback: [],
        learnNotes: buildLearnNotes(job.learning),
        learningTargetPath: job.learning.targetPath
      });
      if (job.skill) prompt = `/${job.skill}\n${prompt}`;
      store.writeJson(path.join(dir, 'prompt.json'), { prompt, round: n, skill: job.skill || '' });
    } catch (e) {
      job.learning.status = 'failed';
      fail(job, 'LEARN_PROMPT_FAILED', e.message);
      return '';
    }
    job.phase = 'learn_generate';
    job.message = `第 ${n} 轮：按学习结论重新生成…`;
    persist(job);
    emit(job);
    const timer = watchProgress(job, dir);
    let result;
    try {
      result = await runCli(job, { prompt, title: `${job.projectName || 'DeckCraft'} · 学习 R${n}`, cwd: dir });
    } finally {
      clearInterval(timer);
    }
    if (job.status === 'canceled' || settleCanceled(job)) {
      if (job.learning) job.learning.status = 'canceled';
      persist(job);
      return '';
    }
    const done = result && result.done;
    if (!done || done.ok === false || (done.task && done.task.status !== 'done')) {
      job.learning.status = 'failed';
      fail(job, 'LEARN_GENERATE_FAILED', `第 ${n} 轮生成超时或失败`);
      return '';
    }
    try {
      if (!fs.statSync(outputPptx).isFile()) throw new Error('未找到本轮生成的 output.pptx');
    } catch (e) {
      job.learning.status = 'failed';
      fail(job, 'LEARN_GENERATE_NO_OUTPUT', e.message);
      return '';
    }
    const dest = path.join(learningDir(job), `student-r${n}.pptx`);
    try {
      fs.copyFileSync(outputPptx, dest);
    } catch (e) {
      job.learning.status = 'failed';
      fail(job, 'LEARN_COPY_FAILED', e.message);
      return '';
    }
    job.learning.lastStudentPath = dest;
    job.pages = (job.pages || []).map((p) => ({ ...p, status: 'done' }));
    job.done = job.total = job.pages.length || job.total;
    appendLog(job, `## 第 ${n} 轮生成\n\n- 产物：${dest}`);
    persist(job);
    emit(job);
    return dest;
  }

  async function evaluateRound(job, n, studentPath, template) {
    const dir = roundDir(job, 'eval', n);
    const targetCopy = path.join(dir, 'target.pptx');
    const studentCopy = path.join(dir, 'student.pptx');
    try {
      fs.copyFileSync(job.learning.targetPath, targetCopy);
      fs.copyFileSync(studentPath, studentCopy);
    } catch (e) {
      job.learning.status = 'failed';
      fail(job, 'LEARN_EVAL_COPY_FAILED', e.message);
      return null;
    }
    const prompt = buildEvalPrompt({
      evalDir: dir,
      targetPath: targetCopy,
      studentPath: studentCopy,
      round: n,
      maxRounds: job.learning.maxRounds,
      targetScore: job.learning.targetScore,
      template,
      learning: job.learning
    });
    const result = await runCli(job, { prompt, title: `${job.projectName || 'DeckCraft'} · 学习评估 R${n}`, cwd: dir });
    if (job.status === 'canceled' || settleCanceled(job)) {
      if (job.learning) job.learning.status = 'canceled';
      persist(job);
      return null;
    }
    const done = result && result.done;
    if (!done || done.ok === false) {
      job.learning.status = 'failed';
      fail(job, 'LEARN_EVAL_FAILED', `第 ${n} 轮评估超时或失败`);
      return null;
    }
    let data = store.readJson(path.join(dir, 'learn-eval.json'), null);
    if (!data) data = parseJson(result.text);
    if (!data || typeof data !== 'object') {
      job.learning.status = 'failed';
      fail(job, 'LEARN_EVAL_EMPTY', `第 ${n} 轮评估未产出 learn-eval.json`);
      return null;
    }
    const overall = clampInt(data.overall, 0, 100, 0);
    const dims = data.dimensions && typeof data.dimensions === 'object' ? data.dimensions : {};
    const record = {
      round: n,
      overall,
      dimensions: {
        layout: clampInt(dims.layout, 0, 100, 0),
        visual: clampInt(dims.visual, 0, 100, 0),
        storyline: clampInt(dims.storyline, 0, 100, 0),
        knowledge: clampInt(dims.knowledge, 0, 100, 0),
        density: clampInt(dims.density, 0, 100, 0),
        consistency: clampInt(dims.consistency, 0, 100, 0)
      },
      unified: !!data.unified || overall >= job.learning.targetScore,
      learned: strList(data.learned, 12),
      notLearned: strList(data.notLearned, 12),
      gaps: strList(data.gaps, 12),
      learnings: strList(data.learnings, 12),
      summary: String(data.summary || '').slice(0, 300),
      guidance: '',
      studentPath,
      evaluatedAt: Date.now()
    };
    job.learning.history.push(record);
    if (overall >= (job.learning.bestOverall || 0)) {
      job.learning.bestOverall = overall;
      job.learning.bestRound = n;
      job.learning.bestStudentPath = studentPath;
    }
    try {
      const dirStore = learningDir(job);
      store.writeJson(path.join(dirStore, `eval-r${n}.json`), data);
      fs.copyFileSync(studentPath, path.join(dirStore, `student-r${n}.pptx`));
    } catch (_) { /* 归档尽力而为 */ }
    appendLog(job, [
      `## 第 ${n} 轮评估`,
      `- 对齐度：${overall}（目标 ${job.learning.targetScore}）`,
      `- 统一水准：${record.unified ? '是' : '否'}`,
      `- 已学到：${record.learned.join('；') || '（无）'}`,
      `- 未学到：${record.notLearned.join('；') || '（无）'}`,
      `- 学习结论：${record.learnings.join('；') || '（无）'}`
    ].join('\n'));
    job.learning.status = 'running';
    persist(job);
    emit(job);
    return record;
  }

  function writeReport(job, unified) {
    try {
      const dir = learningDir(job);
      const rows = (job.learning.history || []).map((h) => `| ${h.round} | ${h.overall} | ${h.unified ? '是' : '否'} | ${h.learned.length} | ${h.notLearned.length} |`);
      const body = [
        '# 持续学习报告',
        '',
        `- 目标：${job.learning.targetName}`,
        `- 轮次：${job.learning.history.length} / ${job.learning.maxRounds}`,
        `- 最佳：R${job.learning.bestRound} · ${job.learning.bestOverall}`,
        `- 目标评分：${job.learning.targetScore}`,
        `- 结果：${unified ? '已统一' : '未达统一水准'}`,
        '',
        '| 轮次 | 对齐度 | 统一 | 已学到 | 未学到 |',
        '|---|---|---|---|---|',
        ...rows
      ].join('\n');
      const file = path.join(dir, 'report.md');
      fs.writeFileSync(file, body, 'utf8');
      job.learning.reportPath = file;
    } catch (e) {
      console.warn('[Deck] 写学习报告失败:', e.message);
    }
  }

  return { generateRound, evaluateRound, writeReport, learningDir, appendLog };
}

module.exports = { createLearnRounds };
