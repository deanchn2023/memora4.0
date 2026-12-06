'use strict';

/**
 * 知识视频成片质检（8 项质量门）
 *
 * 自动项如实给出 pass/warn/fail；需要人工确认的项固定为 manual，不得显示为通过。
 * 本模块只读写项目与 outputs 文件状态，不创建会话、不依赖 electron。
 */

const fs = require('fs');
const path = require('path');
const { optionsOf } = require('./options');

const CHARS_PER_SECOND = 4.5;
const MIN_RATE = 2.5;
const MAX_RATE = 7;
const DEVIATION_LIMIT = 0.4;
const DEFAULT_TARGET_SECONDS = 60;

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function charLength(text) {
  return Array.from(String(text == null ? '' : text)).length;
}

function answer(project, key) {
  const answers = project && project.intake && project.intake.answers;
  const value = answers && answers[key];
  return typeof value === 'string' ? value.trim() : '';
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function scenesOf(project) {
  const storyboard = project && project.storyboard;
  return storyboard && Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
}

function sceneId(scene, index) {
  const id = Number(scene && scene.id);
  return Number.isFinite(id) ? id : index + 1;
}

/** 目标时长：brief.targetSeconds → 访谈 platform 文本 → 默认 60 秒 */
function targetSeconds(project) {
  const brief = project && project.brief && typeof project.brief === 'object' ? project.brief : {};
  const direct = Math.round(Number(brief.targetSeconds) || 0);
  if (direct > 0) return direct;
  const platform = answer(project, 'platform');
  const minutes = /(\d+(?:\.\d+)?)\s*分钟/.exec(platform);
  if (minutes) return Math.max(1, Math.round(Number(minutes[1]) * 60));
  const seconds = /(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i.exec(platform);
  if (seconds) return Math.max(1, Math.round(Number(seconds[1])));
  return DEFAULT_TARGET_SECONDS;
}

/** 质量门只存结构化文案键与参数，由渲染层按当前语言翻译 */
function gate(id, status, detailKey, detailParams) {
  return {
    id,
    labelKey: `video.qa.${id.toLowerCase()}`,
    status,
    detailKey,
    detailParams: detailParams && typeof detailParams === 'object' ? detailParams : null
  };
}

function gateMaterials(project) {
  const source = project && project.source && typeof project.source === 'object' ? project.source : {};
  const files = Array.isArray(source.files) ? source.files : [];
  const uploaded = Array.isArray(source.materials) ? source.materials : [];
  const links = Array.isArray(source.links) ? source.links : [];
  const pasted = nonEmptyString(source.pastedText);
  if (uploaded.length) {
    return gate('G1', 'pass', 'video.qa.detail.G1.passMaterials', { files: uploaded.length });
  }
  if (links.length) {
    return gate('G1', 'pass', 'video.qa.detail.G1.passLinks', { links: links.length });
  }
  if (files.length && pasted) {
    return gate('G1', 'pass', 'video.qa.detail.G1.passBoth', { files: files.length });
  }
  if (files.length) {
    return gate('G1', 'pass', 'video.qa.detail.G1.passFiles', { files: files.length });
  }
  if (pasted) return gate('G1', 'pass', 'video.qa.detail.G1.passText');
  return gate('G1', 'warn', 'video.qa.detail.G1.warn');
}

function gateConceptSample(project) {
  const selected = nonEmptyString(project && project.selectedConceptId);
  const sample = project && project.sample && typeof project.sample === 'object' ? project.sample : null;
  const confirmedAt = sample && nonEmptyString(sample.confirmedAt) ? sample.confirmedAt.trim() : '';
  if (selected && confirmedAt) {
    return gate('G2', 'pass', 'video.qa.detail.G2.pass', {
      concept: String(project.selectedConceptId).trim()
    });
  }
  if (selected) return gate('G2', 'warn', 'video.qa.detail.G2.warnConfirmed', { concept: String(project.selectedConceptId).trim() });
  if (confirmedAt) return gate('G2', 'warn', 'video.qa.detail.G2.warnSelected');
  return gate('G2', 'warn', 'video.qa.detail.G2.warnBoth');
}

function gateNarrationRate(project) {
  if (!optionsOf(project).voiceover) {
    return gate('G3', 'pass', 'video.qa.detail.G3.muted');
  }
  const scenes = scenesOf(project);
  const totalChars = scenes.reduce((sum, scene) => sum + charLength(scene && scene.narration), 0);
  const target = targetSeconds(project);
  const rate = totalChars / target;
  const params = { chars: totalChars, target, rate: rate.toFixed(2) };
  if (rate >= MIN_RATE && rate <= MAX_RATE) return gate('G3', 'pass', 'video.qa.detail.G3', params);
  return gate('G3', 'warn', 'video.qa.detail.G3', params);
}

function gateCoverage(project) {
  const scenes = scenesOf(project);
  if (!scenes.length) return gate('G4', 'fail', 'video.qa.detail.G4.empty');
  const problems = [];
  scenes.forEach((scene, index) => {
    const missingNarration = !nonEmptyString(scene && scene.narration);
    const missingDuration = !(Number(scene && scene.durationSec) > 0);
    if (missingNarration || missingDuration) problems.push(`#${sceneId(scene, index)}`);
  });
  if (problems.length) {
    const shown = problems.slice(0, 6).join(', ');
    const more = Math.max(0, problems.length - 6);
    const key = more ? 'video.qa.detail.G4.problemsMore' : 'video.qa.detail.G4.problems';
    return gate('G4', 'fail', key, { scenes: shown, more });
  }
  return gate('G4', 'pass', 'video.qa.detail.G4.pass', { count: scenes.length });
}

function gateSceneTiming(project) {
  const scenes = scenesOf(project);
  const outliers = [];
  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index];
    const duration = Number(scene && scene.durationSec);
    if (!(duration > 0)) continue;
    const estimate = charLength(scene && scene.narration) / CHARS_PER_SECOND;
    if (Math.abs(estimate - duration) / duration > DEVIATION_LIMIT) outliers.push(sceneId(scene, index));
  }
  if (!outliers.length) return gate('G5', 'pass', 'video.qa.detail.G5.pass');
  return gate('G5', 'warn', 'video.qa.detail.G5.warn', { scenes: outliers.join(', ') });
}

function gateSync() {
  return gate('G6', 'manual', 'video.qa.detail.G6.manual');
}

function gateOutput(project) {
  const outputs = Array.isArray(project && project.outputs) ? project.outputs : [];
  const latest = outputs.length ? outputs[outputs.length - 1] : null;
  const file = latest && nonEmptyString(latest.file) ? String(latest.file).trim() : '';
  const ratio = optionsOf(project).ratio;
  const suffix = ratio ? 'Ratio' : '';
  if (!file) return gate('G7', 'fail', 'video.qa.detail.G7.noFile' + suffix, { ratio });
  try {
    const stat = fs.statSync(path.resolve(file));
    if (stat.isFile() && stat.size > 0) {
      const mb = (stat.size / (1024 * 1024)).toFixed(1);
      return gate('G7', 'pass', 'video.qa.detail.G7.pass' + suffix, { size: mb, ratio });
    }
  } catch (_) { /* 文件不存在或不可读，按失败处理 */ }
  return gate('G7', 'fail', 'video.qa.detail.G7.fail' + suffix, { ratio });
}

function gateTitle(project) {
  const title = String((project && project.title) || '').trim();
  if (title) return gate('G8', 'pass', 'video.qa.detail.G8.pass');
  return gate('G8', 'warn', 'video.qa.detail.G8.warn');
}

function summarize(gates) {
  const summary = { pass: 0, warn: 0, manual: 0, fail: 0 };
  for (const item of gates) {
    if (Object.prototype.hasOwnProperty.call(summary, item.status)) summary[item.status] += 1;
  }
  return summary;
}

function createQa({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.update !== 'function') {
    throw new Error('createQa 需要注入 store');
  }

  /** 重新运行会整体覆盖 project.qa */
  function run(id) {
    const project = store.get(id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const outputs = Array.isArray(project.outputs) ? project.outputs : [];
    if (project.status !== 'completed' || !outputs.length) {
      return fail('NOT_READY', '成片尚未就绪，完成制作后才能质检');
    }

    const gates = [
      gateMaterials(project),
      gateConceptSample(project),
      gateNarrationRate(project),
      gateCoverage(project),
      gateSceneTiming(project),
      gateSync(),
      gateOutput(project),
      gateTitle(project)
    ];
    const summary = summarize(gates);
    const qa = { runAt: new Date().toISOString(), gates, summary };
    const updated = store.update({ id: project.id, patch: { qa, step: 6 } });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const detail = `pass ${summary.pass} / warn ${summary.warn} / manual ${summary.manual} / fail ${summary.fail}`;
    const finalProject = store.appendDecision(project.id, { action: 'qa', detail }) || updated;
    return { ok: true, qa, project: finalProject };
  }

  return { run };
}

module.exports = { createQa };
