// ============================================================
// knowledgeRunner.js — 知识跟随单次问答执行器
//
// 职责：检索资料 → 组装 prompt → 串行等待 DSH 空闲 → 流式收答案。
// 只做一次问答，不持有面板/队列状态；由 KnowledgeFollow 调用。
// ============================================================
(function () {
  'use strict';

  var DSH_TIMEOUT_MS = 60000;
  var BUSY_RETRY_MS = 2000;
  var BUSY_MAX_WAIT_MS = 60000;

  var SYSTEM_ROLE = [
    '你是会议实时知识助手。只依据【会议上下文】与【资料】回答，不得编造。',
    '无论会议原文是中文、英文、日文还是韩文，一律使用简体中文回答。',
    '输出要求：',
    '1. 先给结论，控制在 120 字以内；',
    '2. 再给 1-3 条依据，每条不超过 60 字；',
    '3. 资料不足或资料与问题无关时，直接回答「资料中未提及」并说明还需要什么信息，不要罗列无关依据；',
    '4. 只有实际引用资料时才在末尾标注编号（如 [1][2]），未引用则不要标注。'
  ].join('\n');

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // 面向用户的错误文案取词
  function t(key, fallback) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback);
    }
    return fallback || key;
  }

  function speakerLabel(ctx, speakerId) {
    if (ctx && typeof ctx.speakerLabel === 'function' && speakerId) {
      try { return ctx.speakerLabel(speakerId) || '说话人'; } catch (_) {}
    }
    return '说话人';
  }

  function buildPrompt(ctx, job, sources) {
    var c = ctx || {};
    var lines = [];
    if (c.title) lines.push('【会议标题】' + c.title);
    lines.push('【会议上下文】');
    var context = Array.isArray(job.context) ? job.context : [];
    if (context.length) {
      context.forEach(function (u) {
        lines.push(speakerLabel(c, u.speakerId) + '：' + String(u.text || ''));
      });
    } else {
      lines.push('（暂无）');
    }
    lines.push('【资料】');
    if (sources.length) {
      sources.forEach(function (s, i) {
        lines.push('[' + (i + 1) + '] 《' + (s.title || '未命名笔记') + '》 片段：' + (s.snippet || ''));
      });
    } else {
      lines.push('（未检索到匹配资料，请明确说明资料不足）');
    }
    lines.push('【当前问题】');
    lines.push(job.card.question);
    return lines.join('\n');
  }

  async function waitIdle(maxMs) {
    var E = window.electronAPI;
    if (!E || !E.dshGetStatus) return true;
    var start = Date.now();
    while (Date.now() - start < maxMs) {
      var st = null;
      try { st = await E.dshGetStatus(); } catch (_) { return true; }
      if (!st || !st.success || !st.busy) return true;
      await sleep(BUSY_RETRY_MS);
    }
    return false;
  }

  async function searchSources(question, excludeNoteId) {
    try {
      var found = await window.KnowledgeRetriever.search({
        question: question,
        excludeNoteId: excludeNoteId || '',
        limit: 3
      });
      return found.sources || [];
    } catch (_) {
      return [];
    }
  }

  /** 订阅流事件直到 done/error/timeout，返回最终结果 */
  function streamAnswer(E, prompt, hooks, opts) {
    return new Promise(function (resolve) {
      var answer = '';
      var finished = false;
      var timer = null;
      // 传入 sessionId 时复用同一场录音的会话；未传则由首个 session 事件回填
      var sid = (opts && opts.sessionId) || null;
      var off = null;
      var pendingRender = false;

      function finish(status, error, resultText) {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        try { if (off) off(); } catch (_) {}
        resolve({
          status: status,
          answer: answer || resultText || '',
          error: error || ''
        });
      }

      try {
        off = E.onDSHStream(function (ev) {
          if (!ev || finished) return;
          if (ev.event === 'session') {
            if (!sid) {
              sid = ev.sessionId;
              if (opts && typeof opts.onSession === 'function') {
                try { opts.onSession(sid); } catch (_) {}
              }
            }
            return;
          }
          if (!sid || (ev.sessionId && ev.sessionId !== sid)) return;
          if (ev.event === 'delta' && ev.content) {
            answer += ev.content;
            if (pendingRender) return;
            pendingRender = true;
            setTimeout(function () {
              pendingRender = false;
              if (!finished && hooks.onStream) hooks.onStream(answer);
            }, 100);
          } else if (ev.event === 'error') {
            finish('error', ev.error || t('kf.err.dshAnswer', 'DSH 回答失败'));
          } else if (ev.event === 'done') {
            finish('done', '', ev.result || '');
          }
        });
      } catch (_) {}

      // 整理类长任务可通过 opts.timeoutMs 放宽超时
      var timeoutMs = Number(opts && opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DSH_TIMEOUT_MS;
      timer = setTimeout(function () { finish('timeout', t('kf.err.timeout', '回答超时，可重试')); }, timeoutMs);

      var payload = { message: prompt, systemRole: SYSTEM_ROLE };
      if (opts && opts.sessionId) payload.sessionId = opts.sessionId;
      E.dshInvoke(payload).then(function (ret) {
        if (finished) return;
        if (ret && ret.success) finish('done', '', ret.result || '');
        else finish('error', (ret && ret.error) || t('kf.err.dshCall', 'DSH 调用失败'));
      }).catch(function (e) {
        finish('error', e.message);
      });
    });
  }

  /**
   * 执行一次问答。
   * 引擎：豆包 CLI（默认，低推理强度）/ DSH 极简模式。
   * @param {{card:Object, context:Array}} job
   * @param {Object|null} ctx 会议上下文（title/noteId/speakerLabel）
   * @param {{onSources?:Function, onStatus?:Function, onStream?:Function}} hooks
   * @param {{sessionId?:string, onSession?:Function}} [opts] 同一场录音复用会话
   * @returns {Promise<{status:string, answer:string, error:string}>}
   */
  async function run(job, ctx, hooks, opts) {
    var h = hooks || {};
    var E = window.electronAPI;
    var sources = await searchSources(job.card.question, ctx && ctx.noteId);
    if (h.onSources) h.onSources(sources);
    var prompt = buildPrompt(ctx, job, sources);

    if (readEngine() === 'dsh') return dshAnswer(E, prompt, h, opts);

    if (!E || !E.knowledgeAskDoubao) {
      return { status: 'error', answer: '', error: t('kf.err.doubaoUnsupported', '当前环境不支持豆包速记') };
    }
    return doubaoAnswer(E, prompt, h, opts);
  }

  /** 豆包 CLI：整段返回，用一次 onStream 呈现（面板同样有流式观感） */
  async function doubaoAnswer(E, prompt, hooks, opts) {
    if (hooks.onStatus) hooks.onStatus('streaming');
    var ret = null;
    try {
      ret = await E.knowledgeAskDoubao({
        prompt: prompt,
        systemRole: SYSTEM_ROLE,
        sessionId: (opts && opts.sessionId) || ''
      });
    } catch (e) {
      return { status: 'error', answer: '', error: e.message || t('kf.err.doubaoCall', '豆包速记调用失败') };
    }
    if (!ret || !ret.success) {
      var err = (ret && ret.error) || t('kf.err.doubaoCall', '豆包速记调用失败');
      if (ret && ret.error === 'DOUBAO_CLI_NOT_FOUND') {
        err = t('kf.err.doubaoMissing', '未找到豆包 CLI，请先安装并登录');
      }
      return { status: 'error', answer: '', error: err };
    }
    var answer = String(ret.answer || '');
    // 回填本次会话 id：首次由 CLI 新建，后续问题带上它续聊
    if (ret.sessionId && opts && typeof opts.onSession === 'function') {
      try { opts.onSession(ret.sessionId); } catch (_) {}
    }
    if (hooks.onStream) hooks.onStream(answer);
    return { status: 'done', answer: answer, error: '' };
  }

  /** DSH 极简模式：沿用共享运行时的串行问答链路 */
  async function dshAnswer(E, prompt, hooks, opts) {
    if (!E || !E.dshInvoke) {
      return { status: 'error', answer: '', error: t('kf.err.unsupported', '当前环境不支持 DSH') };
    }

    var idle = await waitIdle(BUSY_MAX_WAIT_MS);
    if (!idle) {
      return { status: 'error', answer: '', error: t('kf.err.busy', '小忆正忙，请稍后重试') };
    }

    var cfg = null;
    try { cfg = await E.dshGetConfig(); } catch (_) {}
    if (!cfg || !cfg.apiKey) {
      return {
        status: 'error',
        answer: '',
        error: t('kf.err.notConfigured', 'DSH 未配置，请到「设置 → DSH」填写 API Key')
      };
    }

    if (hooks.onStatus) hooks.onStatus('streaming');
    // 极简模式：只作答不调工具，避免知识跟随触发检索/执行类工具而变慢
    var minimal = '【极简模式】不要调用任何工具，直接依据下方资料作答。\n\n' + prompt;
    return streamAnswer(E, minimal, hooks, opts);
  }

  /** 知识跟随引擎：默认豆包 CLI，可在设置中切换 DSH */
  function readEngine() {
    try {
      if (window.KnowledgeSettings && window.KnowledgeSettings.getEngine) {
        return window.KnowledgeSettings.getEngine();
      }
      return Store.getSettings().knowledgeFollowEngine === 'dsh' ? 'dsh' : 'doubao';
    } catch (_) {
      return 'doubao';
    }
  }

  /** 通用一次问答（不检索资料、不套知识跟随格式），供会议问题整理等复用 */
  async function runPrompt(prompt, hooks, opts) {
    var h = hooks || {};
    var E = window.electronAPI;
    if (readEngine() === 'dsh') return dshAnswer(E, prompt, h, opts);
    return doubaoAnswer(E, prompt, h, opts);
  }

  window.KnowledgeRunner = { run: run, runPrompt: runPrompt, buildPrompt: buildPrompt };
})();
