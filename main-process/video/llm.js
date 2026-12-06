'use strict';

/**
 * 视频 LLM 中间产物生成（方案 / 小样 / 分镜 / 单镜重写）
 *
 * 依赖由装配层注入：callAI、log。
 * 不伪造 fallback；调用、解析或字段校验失败都返回 { ok:false, error }。
 * 错误信息不包含密钥或原始异常内容。
 */

const { requirementPrompt, intakePrompt, conceptsPrompt, samplePrompt, storyboardPrompt, scenePrompt } = require('./prompts');
const { extractJson, toInt, safeString } = require('./json');

const SCENE_TYPES = new Set(['动态图形', '代码动效', '图解', '图像', '实拍建议']);
const MAX_NARRATION = 1200;

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function invalid(message) {
  return fail('LLM_INVALID', message);
}

function textOf(value, max = 300) {
  return safeString(value, max);
}

function intOf(value, min, max, fallback) {
  return toInt(value, fallback, min, max);
}

function typeOf(value, fallback = '动态图形') {
  const type = textOf(value, 20);
  return SCENE_TYPES.has(type) ? type : fallback;
}

function listOf(value, maxItems, maxLen) {
  return Array.isArray(value)
    ? value.map((item) => textOf(item, maxLen)).filter(Boolean).slice(0, maxItems)
    : [];
}

function createVideoLlm({ callAI, log } = {}) {
  const logger = log && typeof log.error === 'function' ? log : console;

  /**
   * 调用 AI 并提取 JSON。
   * @returns {Promise<{ok:true,data:object}|{ok:false,error:{code:string,message:string}}>}
   */
  async function runJson({ module, messages, timeoutMs = 120000 }) {
    if (typeof callAI !== 'function') {
      return fail('LLM_UNAVAILABLE', 'AI 服务未配置，请先在设置中配置模型');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort(); } catch (_) { /* ignore */ }
    }, Math.max(5000, Number(timeoutMs) || 120000));

    let result;
    try {
      result = await callAI({
        module,
        category: 'highvol',
        structured: true,
        messages,
        signal: controller.signal
      });
    } catch (e) {
      // 只记录错误类型，避免把请求细节或密钥写入日志
      logger.error(`[Video][${module}] AI 调用异常: ${(e && e.name) || 'Error'}`);
      return fail('LLM_UNAVAILABLE', 'AI 服务暂不可用，请稍后重试');
    } finally {
      clearTimeout(timer);
    }

    const response = result && result.response ? result.response : result;
    if (!response || !response.ok) {
      logger.error(`[Video][${module}] AI 返回失败: ${(response && response.status) || 'no-response'}`);
      return fail('LLM_UNAVAILABLE', 'AI 服务暂不可用，请稍后重试');
    }

    let content = typeof response._fullContent === 'string' ? response._fullContent : '';
    if (!content && typeof response.json === 'function') {
      try {
        const data = await response.json();
        content = data && data.choices && data.choices[0] && data.choices[0].message
          ? data.choices[0].message.content || ''
          : '';
      } catch (_) {
        content = '';
      }
    }
    if (!content && typeof response.text === 'function') {
      try { content = await response.text(); } catch (_) { content = ''; }
    }
    content = String(content || '').trim();
    if (!content) return fail('LLM_PARSE', 'AI 返回内容为空，请重试');

    const data = extractJson(content);
    if (!data || typeof data !== 'object') {
      return fail('LLM_PARSE', 'AI 返回格式无法解析，请重试');
    }
    return { ok: true, data };
  }

  /**
   * 合并需求描述：基于已有正文与当前全部标签重新生成完整文本。
   * 素材解析补充块不参与改写，合并后原样追加，避免丢失素材事实。
   */
  async function generateRequirement(project, tag, options = {}) {
    const source = (project && project.source) || {};
    const full = String(source.pastedText || '').trim();
    const appendedBlock = source.digest && typeof source.digest.appendedBlock === 'string'
      ? source.digest.appendedBlock
      : '';
    let existing = full;
    let suffix = '';
    if (appendedBlock && full.endsWith(appendedBlock)) {
      existing = full.slice(0, -appendedBlock.length).trim();
      suffix = appendedBlock;
    }
    const result = await runJson({
      module: 'video_requirement',
      messages: requirementPrompt(project, tag, {
        existing,
        tags: options.tags,
        action: options.action
      }),
      timeoutMs: 60000
    });
    if (!result.ok) return result;
    const text = textOf(result.data.description, 20000);
    if (!text) return invalid('AI 未返回需求描述，请重试');
    const conflicts = listOf(result.data.conflicts, 6, 200);
    const merged = suffix ? `${text.replace(/\s+$/, '')}${suffix}` : text;
    return { ok: true, text: merged, conflicts };
  }

  async function generateIntake(project, digest) {
    const result = await runJson({
      module: 'video_intake_fill',
      messages: intakePrompt(project, digest),
      timeoutMs: 60000
    });
    if (!result.ok) return result;
    const data = result.data && typeof result.data === 'object' ? result.data : {};
    const rawAnswers = data.answers && typeof data.answers === 'object' ? data.answers : {};
    const answers = {};
    for (const key of ['purpose', 'audience', 'platform', 'style', 'takeaway']) {
      const value = safeString(rawAnswers[key], 80);
      if (value) answers[key] = value;
    }
    const summary = safeString(data.summary, 2000);
    const suggestions = Array.isArray(data.suggestions)
      ? data.suggestions.map((item) => safeString(item, 120)).filter(Boolean).slice(0, 4)
      : [];
    if (!summary && !Object.keys(answers).length) return invalid('AI 未返回可用的访谈信息');
    return { ok: true, answers, summary, suggestions };
  }

  async function generateConcepts(project, materials) {
    const result = await runJson({ module: 'video_concepts', messages: conceptsPrompt(project, materials) });
    if (!result.ok) return result;
    const raw = result.data;
    const list = Array.isArray(raw.concepts) ? raw.concepts.slice(0, 3) : [];
    if (list.length < 3) return invalid('AI 未返回完整的 3 个方案，请重试');

    const ids = ['A', 'B', 'C'];
    const concepts = [];
    for (let i = 0; i < 3; i += 1) {
      const item = list[i];
      if (!item || typeof item !== 'object') return invalid('方案字段不完整，请重试');
      const title = textOf(item.title, 60);
      if (!title) return invalid('方案标题不能为空，请重试');
      concepts.push({
        id: ids[i],
        title,
        hook: textOf(item.hook, 200),
        why: textOf(item.why, 400),
        tags: listOf(item.tags, 8, 40),
        shots: intOf(item.shots, 3, 12, 6),
        visual: textOf(item.visual, 200)
      });
    }
    const assumptions = listOf(raw.assumptions, 10, 300);
    return { ok: true, concepts, assumptions };
  }

  async function generateSample(project, concept, materials) {
    const result = await runJson({ module: 'video_sample', messages: samplePrompt(project, concept, materials) });
    if (!result.ok) return result;
    const raw = result.data.sample;
    if (!raw || typeof raw !== 'object') return invalid('AI 未返回小样内容，请重试');
    const rawScene = raw.scene;
    if (!rawScene || typeof rawScene !== 'object') return invalid('小样缺少代表镜头，请重试');
    const narration = textOf(rawScene.narration, MAX_NARRATION);
    if (!narration) return invalid('小样旁白不能为空，请重试');

    const durationSec = intOf(raw.durationSec, 12, 18, 15);
    const sceneDuration = Math.min(intOf(rawScene.durationSec, 3, 30, 8), durationSec);
    const sample = {
      title: textOf(raw.title, 80),
      durationSec,
      hook: textOf(raw.hook, 300),
      scene: {
        title: textOf(rawScene.title, 80),
        durationSec: sceneDuration,
        narration,
        visual: textOf(rawScene.visual, 400),
        type: typeOf(rawScene.type)
      },
      notes: textOf(raw.notes, 300)
    };
    return { ok: true, sample };
  }

  async function generateStoryboard(project, concept, sample, materials) {
    const result = await runJson({
      module: 'video_storyboard',
      messages: storyboardPrompt(project, concept, sample, materials),
      timeoutMs: 150000
    });
    if (!result.ok) return result;
    const raw = result.data.storyboard;
    if (!raw || typeof raw !== 'object') return invalid('AI 未返回分镜内容，请重试');
    const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
    if (rawScenes.length < 3 || rawScenes.length > 12) {
      return invalid('分镜数量必须在 3-12 个之间，请重试');
    }

    const scenes = [];
    let total = 0;
    for (let i = 0; i < rawScenes.length; i += 1) {
      const item = rawScenes[i];
      if (!item || typeof item !== 'object') return invalid('分镜字段不完整，请重试');
      const narration = textOf(item.narration, MAX_NARRATION);
      if (!narration) return invalid(`第 ${i + 1} 镜旁白为空，请重试`);
      const durationSec = intOf(item.durationSec, 3, 30, 6);
      scenes.push({
        id: i + 1,
        title: textOf(item.title, 80) || `第 ${i + 1} 镜`,
        durationSec,
        narration,
        visual: textOf(item.visual, 400),
        type: typeOf(item.type)
      });
      total += durationSec;
    }
    const warnings = listOf(raw.warnings, 5, 200);
    return { ok: true, storyboard: { scenes, totalDurationSec: total, warnings } };
  }

  async function regenerateScene(project, scene, note, materials) {
    const result = await runJson({
      module: 'video_scene_regenerate',
      messages: scenePrompt(project, scene, note, materials)
    });
    if (!result.ok) return result;
    const raw = result.data.scene;
    if (!raw || typeof raw !== 'object') return invalid('AI 未返回镜头内容，请重试');
    const narration = textOf(raw.narration, MAX_NARRATION);
    if (!narration) return invalid('镜头旁白不能为空，请重试');
    const id = Number(scene && scene.id) || 1;
    const next = {
      id,
      title: textOf(raw.title, 80) || textOf(scene && scene.title, 80) || `第 ${id} 镜`,
      durationSec: intOf(raw.durationSec, 3, 30, Number(scene && scene.durationSec) || 6),
      narration,
      visual: textOf(raw.visual, 400),
      type: typeOf(raw.type, typeOf(scene && scene.type))
    };
    return { ok: true, scene: next };
  }

  return { runJson, generateRequirement, generateIntake, generateConcepts, generateSample, generateStoryboard, regenerateScene };
}

module.exports = { createVideoLlm };
