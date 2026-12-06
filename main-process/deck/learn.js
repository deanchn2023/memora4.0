'use strict';

/**
 * DeckCraft 持续学习编排：同一 job 内多轮「评估 → 学习 → 重新生成」。
 *
 * - 目标样本：用户上传的 PPTX 或当前任务历史版本；
 * - 每轮评估产出 learned / notLearned / learnings，默认暂停等用户确认；
 * - 达标后把最高分轮次设为当前版本，并把学习结论写回技能。
 * 单轮执行在 learnRounds.js，技能写回在 learnSkill.js。
 */

const fs = require('fs');
const path = require('path');
const { publicJob } = require('./jobsView');
const { recordVersion } = require('./jobPhase');
const { createLearnRounds } = require('./learnRounds');
const learnSkill = require('./learnSkill');
const learnSink = require('./learnSink');
const skills = require('./skills');

const MAX_ROUNDS = 10;
const MIN_TARGET = 60;
const MAX_TARGET = 100;

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function createLearn({ store, persist, emit, finish, fail, release, settleCanceled, requeue, getNotebook, getUserData }) {
  const rounds = createLearnRounds({ store, persist, emit, fail, settleCanceled });
  const { appendLog } = rounds;

  function resolveTarget(job, payload) {
    const version = String((payload && payload.targetVersion) || '').trim();
    if (version) {
      if (!/^v\d+$/.test(version)) return null;
      const file = path.join(store.jobDir(job.id), 'versions', `${version}.pptx`);
      try {
        if (!fs.statSync(file).isFile()) return null;
        return { path: file, name: `${job.title || job.templateName || '成品'} · ${version}` };
      } catch (_) {
        return null;
      }
    }
    const raw = String((payload && payload.targetPath) || '').trim();
    if (!raw) return null;
    const file = path.resolve(raw);
    if (path.extname(file).toLowerCase() !== '.pptx') return null;
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) return null;
      return { path: file, name: path.basename(file) };
    } catch (_) {
      return null;
    }
  }

  /** 开始学习：初始化 learning 并重新入队；同一 job，不新建任务 */
  function start(job, payload) {
    if (!job) return { ok: false, error: 'NOT_FOUND' };
    if (job.type !== 'generate' || job.status !== 'done') return { ok: false, error: 'JOB_NOT_READY' };
    if (job.learning && ['running', 'waiting'].includes(job.learning.status)) return { ok: false, error: 'LEARNING_BUSY' };
    const output = store.jobOutputPath(job);
    if (!output) return { ok: false, error: 'NO_OUTPUT' };
    const target = resolveTarget(job, payload || {});
    if (!target) return { ok: false, error: 'NO_TARGET' };
    const skillName = skills.normalizeSkill((payload && payload.skillName) || job.skill || '');
    if (skillName === null) return { ok: false, error: 'INVALID_SKILL' };

    const dir = rounds.learningDir(job);
    const targetPath = path.join(dir, 'target.pptx');
    try {
      fs.copyFileSync(target.path, targetPath);
    } catch (e) {
      return { ok: false, error: 'TARGET_COPY_FAILED', message: e.message };
    }
    job.learning = {
      targetName: target.name,
      targetPath,
      targetVersion: String((payload && payload.targetVersion) || ''),
      maxRounds: clampInt(payload && payload.maxRounds, 1, MAX_ROUNDS, 3),
      targetScore: clampInt(payload && payload.targetScore, MIN_TARGET, MAX_TARGET, 95),
      round: 1,
      status: 'running',
      autoContinue: false,
      history: [],
      logPath: path.join(dir, 'log.md'),
      bestOverall: 0,
      bestRound: 0,
      baseSkill: job.skill || '',
      skillName: skillName || job.skill || '',
      skillPath: '',
      skillWrite: '',
      startedAt: Date.now(),
      finishedAt: null
    };
    appendLog(job, `# 持续学习\n\n- 目标：${target.name}\n- 目标评分：${job.learning.targetScore}\n- 轮次上限：${job.learning.maxRounds}\n- 写回技能：${job.learning.skillName || '（未指定）'}`);
    persist(job);
    requeue(job);
    return { ok: true, job: publicJob(job) };
  }

  /** 用户确认一轮后继续下一轮 */
  function continueLearning(job, payload) {
    if (!job || !job.learning) return { ok: false, error: 'NOT_FOUND' };
    if (job.learning.status !== 'waiting') return { ok: false, error: 'NOT_WAITING' };
    const guidance = String((payload && payload.guidance) || '').trim().slice(0, 1000);
    const history = Array.isArray(job.learning.history) ? job.learning.history : [];
    if (history.length) history[history.length - 1].guidance = guidance;
    job.learning.autoContinue = !!(payload && payload.autoContinue);
    job.learning.status = 'running';
    appendLog(job, `## 第 ${history.length} 轮用户确认\n\n- 补充要求：${guidance || '（无）'}\n- 自动继续：${job.learning.autoContinue ? '是' : '否'}`);
    persist(job);
    requeue(job);
    return { ok: true, job: publicJob(job) };
  }

  function stopLearning(job) {
    if (!job || !job.learning) return { ok: false, error: 'NOT_FOUND' };
    if (job.learning.status !== 'waiting') return { ok: false, error: 'NOT_WAITING' };
    job.learning.status = 'stopped';
    job.learning.finishedAt = Date.now();
    finish(job, 'done', { message: '学习已停止，保留当前结果' });
    return { ok: true, job: publicJob(store.getJob(job.id)) };
  }

  async function finishUnified(job, template) {
    const learning = job.learning;
    learning.status = 'unified';
    learning.finishedAt = Date.now();
    const bestPath = learning.bestStudentPath || '';
    if (learning.bestRound > 1 && bestPath && fs.existsSync(bestPath)) {
      try {
        const dest = path.join(store.jobDir(job.id), 'output.pptx');
        fs.copyFileSync(bestPath, dest);
        const size = fs.statSync(dest).size;
        job.output = { name: 'output.pptx', size };
        recordVersion(store, job);
        job.pages = (job.pages || []).map((p) => ({ ...p, status: 'done' }));
        job.done = job.total = job.pages.length || job.total;
        appendLog(job, `## 学习完成\n\n- 采用第 ${learning.bestRound} 轮产物（对齐度 ${learning.bestOverall}）\n- 已生成新版本 v${job.rev}`);
      } catch (e) {
        console.warn('[Deck] 应用最佳轮次失败:', e.message);
      }
    }
    let skillMsg = '未沉淀';
    if (learning.skillName) {
      const r = learnSkill.writeLearning({
        getUserData,
        skillName: learning.skillName,
        baseSkill: job.skill || '',
        template,
        learning
      });
      if (r && r.ok) {
        learning.skillName = r.skillName;
        learning.skillPath = r.skillPath;
        learning.skillWrite = r.mode;
        learning.archivePath = r.archivePath || '';
        skillMsg = `已写回技能 /${r.skillName}`;
      } else {
        learning.skillWrite = 'failed';
        learning.skillError = (r && (r.error || r.message)) || 'FAILED';
        skillMsg = `技能写回失败（${learning.skillError}）`;
      }
      appendLog(job, `## 技能沉淀\n\n- 结果：${skillMsg}\n- 路径：${learning.skillPath || '（无）'}`);
    }
    rounds.writeReport(job, true);
    finish(job, 'done', { message: `学习完成：R${learning.bestRound} · ${learning.bestOverall}，${skillMsg}` });
  }

  function finishFailed(job) {
    job.learning.status = 'failed';
    job.learning.finishedAt = Date.now();
    rounds.writeReport(job, false);
    finish(job, 'done', { message: `学习未达标：最佳 R${job.learning.bestRound} · ${job.learning.bestOverall}` });
  }

  async function run(job) {
    job.status = 'running';
    job.error = null;
    job.phase = 'learn';
    job.message = '持续学习准备中…';
    persist(job);
    emit(job);
    try {
      if (!job.workDir) {
        const { prepareWorkDir } = require('./workdir');
        prepareWorkDir(job);
      }
      const template = store.getTemplate(job.templateId);
      if (!template) throw new Error('模板不存在或已删除');
      for (;;) {
        if (job.status === 'canceled' || settleCanceled(job)) {
          job.learning.status = 'canceled';
          persist(job);
          return;
        }
        const n = (job.learning.history || []).length + 1;
        job.learning.round = n;
        job.learning.status = 'running';
        let studentPath = '';
        if (n === 1) {
          studentPath = store.jobOutputPath(job);
          if (!studentPath) throw new Error('当前成品不存在，无法开始学习');
          job.message = `第 ${n} 轮：评估当前成品…`;
          persist(job);
          emit(job);
        } else {
          studentPath = await rounds.generateRound(job, n, template);
          if (!studentPath) return;
        }
        job.message = `第 ${n} 轮：豆包评估中…`;
        persist(job);
        emit(job);
        const record = await rounds.evaluateRound(job, n, studentPath, template);
        if (!record) return;
        if (record.unified) {
          await finishUnified(job, template);
          return;
        }
        if (n >= job.learning.maxRounds) {
          finishFailed(job);
          return;
        }
        if (job.learning.autoContinue) continue;
        job.learning.status = 'waiting';
        job.status = 'waiting';
        job.phase = 'learning_waiting';
        job.message = `第 ${n} 轮评估完成，等待确认`;
        persist(job);
        emit(job);
        release(job);
        return;
      }
    } catch (e) {
      if (job.learning) {
        job.learning.status = 'failed';
        job.learning.error = e.message;
      }
      fail(job, 'LEARN_FAILED', e.message);
    }
  }

  /** 模板拆解学习方向入库（由 finalize 调用） */
  function applyTemplateLearn(job, entry) {
    return learnSink.apply({ store, job, entry, getNotebook, getUserData });
  }

  return { start, run, continue: continueLearning, stop: stopLearning, applyTemplateLearn };
}

module.exports = { createLearn };
