// ============================================================
// voiceCaptureTranslate.js — 实时采集非中文句子翻译
//
// 职责：
//  1. 稳定句落屏后判断语种，非中文自动调用 LLM 翻译为中文；
//  2. 译文渲染在原句下方（.vc-utt-trans），并缓存到 capture._translations；
//  3. 知识跟随时优先使用中文译文，避免非中文问句无法命中；
//  4. 保存前按 utterance 与实时句对齐，写入旁车 translations。
// 依赖：window.AudioTranslate.isChineseText、electronAPI.audioTranslateOne。
// ============================================================
(function () {
  'use strict';

  var inflight = 0;
  var versions = {};

  function t(key, fallback) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback);
    }
    return fallback || key;
  }

  /** 是否中文为主：优先复用音频工作台判定，模块缺失时本地兜底 */
  function isChineseText(text) {
    if (window.AudioTranslate && window.AudioTranslate.isChineseText) {
      return window.AudioTranslate.isChineseText(text);
    }
    var s = String(text || '');
    if (!s) return true;
    if (/[\u3040-\u30ff]/.test(s)) return false;
    if (/[\uac00-\ud7af]/.test(s)) return false;
    var latin = s.replace(/[^A-Za-z]/g, '');
    var cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
    return !(latin.length >= 3 && latin.length >= cjk.length);
  }

  function translate(text) {
    var E = window.electronAPI;
    var src = String(text || '').trim();
    if (!E || !E.audioTranslateOne || !src) return Promise.resolve(null);
    return E.audioTranslateOne({ text: src, targetLang: '中文' })
      .then(function (res) {
        if (!res || !res.success || !res.text) return null;
        var out = String(res.text).trim();
        return out || null;
      })
      .catch(function () { return null; });
  }

  function render(root, id, text, state) {
    if (!root) return;
    var row = root.querySelector('.vc-utt[data-id="' + id + '"]');
    var body = row && row.querySelector('.vc-utt-body');
    if (!body) return;
    var el = body.querySelector('.vc-utt-trans');
    if (!el) {
      el = document.createElement('span');
      el.className = 'vc-utt-trans';
      body.appendChild(el);
    }
    el.classList.toggle('is-pending', state === 'pending');
    el.classList.toggle('is-fail', state === 'fail');
    el.textContent = text || '';
  }

  function emit(utterance) {
    if (!utterance || !window.KnowledgeFollow || !window.KnowledgeFollow.onUtterance) return;
    try { window.KnowledgeFollow.onUtterance(utterance); } catch (_) {}
  }

  function cache(capture, id, text) {
    if (!capture || !id || !text) return;
    if (!capture._translations) capture._translations = {};
    capture._translations[id] = text;
  }

  function bump(id) {
    versions[id] = (versions[id] || 0) + 1;
    return versions[id];
  }

  function stale(id, version) {
    return versions[id] !== version;
  }

  /**
   * 稳定句入口：中文直接知识跟随；非中文先翻译再展示与跟随。
   * @param {Object} capture VoiceCapture 实例（缓存译文）
   * @param {Element} root 采集根节点
   * @param {Object} item 实时句 { id, text, atMs }
   * @param {Function} makeUtterance (text) => utterance
   */
  function handleStable(capture, root, item, makeUtterance) {
    if (!item || !item.text) return;
    var build = typeof makeUtterance === 'function'
      ? makeUtterance
      : function (text) {
        return { id: item.id, text: text || item.text, startMs: item.atMs, endMs: item.atMs + 1000, speakerId: null };
      };
    if (isChineseText(item.text)) {
      emit(build(item.text));
      return;
    }
    var cached = capture && capture._translations && capture._translations[item.id];
    if (cached) {
      render(root, item.id, cached, 'done');
      emit(build(cached));
      return;
    }
    render(root, item.id, t('voice.capture.translating', '翻译中…'), 'pending');
    var version = bump(item.id);
    inflight += 1;
    translate(item.text).then(function (text) {
      inflight -= 1;
      if (stale(item.id, version)) return;
      if (text) {
        cache(capture, item.id, text);
        render(root, item.id, text, 'done');
        emit(build(text));
      } else {
        render(root, item.id, t('voice.capture.translateFail', '翻译失败'), 'fail');
        emit(build(item.text));
      }
    });
  }

  function isQuestion(text) {
    if (window.KnowledgeQuestion && window.KnowledgeQuestion.isQuestion) {
      return window.KnowledgeQuestion.isQuestion(text);
    }
    return /[？?]\s*$/.test(String(text || ''));
  }

  function notifyNotQuestion(capture) {
    if (!capture || typeof capture._toast !== 'function') return;
    try {
      capture._toast(t('voice.capture.notQuestion', '这句话不是问题，未发送知识跟随'));
    } catch (_) { /* ignore */ }
  }

  /** 双击句子：目标句必须是问句；上文 3 条仅作为理解上下文 */
  function ask(capture, root, item, sentences) {
    if (!item || !item.text) return;
    var list = Array.isArray(sentences) ? sentences : [];
    var idx = list.indexOf(item);
    var ctx = list.slice(Math.max(0, idx - 3), idx).map(function (s) {
      return { id: s.id, text: s.text, startMs: s.atMs, endMs: s.atMs, speakerId: null };
    });
    function fire(text) {
      if (!isQuestion(text || item.text) && !isQuestion(item.text)) {
        notifyNotQuestion(capture);
        return;
      }
      if (!window.KnowledgeFollow || !window.KnowledgeFollow.ask) {
        return;
      }
      try {
        window.KnowledgeFollow.ask({
          source: 'capture',
          mode: 'manual',
          title: capture && capture._title ? capture._title() : '',
          utterance: {
            id: item.id,
            text: text || item.text,
            startMs: item.atMs,
            endMs: item.atMs + 1000,
            speakerId: null
          },
          contextUtterances: ctx
        });
      } catch (_) { /* ignore */ }
    }
    if (isChineseText(item.text)) {
      fire(item.text);
      return;
    }
    var cached = capture && capture._translations && capture._translations[item.id];
    if (cached) {
      fire(cached);
      return;
    }
    render(root, item.id, t('voice.capture.translating', '翻译中…'), 'pending');
    var version = bump(item.id);
    inflight += 1;
    translate(item.text).then(function (text) {
      inflight -= 1;
      if (stale(item.id, version)) return;
      if (!text) {
        render(root, item.id, t('voice.capture.translateFail', '翻译失败'), 'fail');
        fire(item.text);
        return;
      }
      cache(capture, item.id, text);
      render(root, item.id, text, 'done');
      fire(text);
    });
  }

  /** 用户修正原文后刷新译文：只更新展示与缓存，不触发知识跟随 */
  function refresh(capture, root, item) {
    if (!item) return;
    if (capture && capture._translations) delete capture._translations[item.id];
    var row = root && root.querySelector('.vc-utt[data-id="' + item.id + '"]');
    var body = row && row.querySelector('.vc-utt-body');
    var old = body && body.querySelector('.vc-utt-trans');
    if (old) old.remove();
    if (isChineseText(item.text)) {
      bump(item.id);
      return;
    }
    render(root, item.id, t('voice.capture.translating', '翻译中…'), 'pending');
    var version = bump(item.id);
    inflight += 1;
    translate(item.text).then(function (text) {
      inflight -= 1;
      if (stale(item.id, version)) return;
      if (text) {
        cache(capture, item.id, text);
        render(root, item.id, text, 'done');
      } else {
        render(root, item.id, t('voice.capture.translateFail', '翻译失败'), 'fail');
      }
    });
  }

  /** 保存前等待在途翻译（最多 ms 毫秒），尽量让旁车带上译文 */
  function flush(ms) {
    var limit = Number(ms) || 2000;
    var start = Date.now();
    return new Promise(function (resolve) {
      (function tick() {
        if (!inflight || Date.now() - start >= limit) {
          resolve();
          return;
        }
        setTimeout(tick, 100);
      })();
    });
  }

  /** 实时句译文 → 落盘 utteranceId 译文；优先按文本对齐，其次等长按下标 */
  function mapForSave(utterances, sentences, translations) {
    var out = {};
    var list = Array.isArray(utterances) ? utterances : [];
    var src = Array.isArray(sentences) ? sentences : [];
    var map = translations && typeof translations === 'object' ? translations : {};
    list.forEach(function (u, i) {
      if (!u || !u.id) return;
      var match = null;
      for (var j = 0; j < src.length; j++) {
        if (src[j] && src[j].text === u.text) { match = src[j]; break; }
      }
      if (!match && src.length === list.length) match = src[i];
      if (match && map[match.id]) out[u.id] = map[match.id];
    });
    return out;
  }

  window.VoiceCaptureTranslate = {
    isChineseText: isChineseText,
    handleStable: handleStable,
    ask: ask,
    refresh: refresh,
    flush: flush,
    mapForSave: mapForSave
  };
})();
