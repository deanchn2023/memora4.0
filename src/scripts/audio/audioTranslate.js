// ============================================================
// audioTranslate.js — 多语种展示 / 双击非中文句子翻译
//
// 职责：
//  1. 在转写工具栏渲染本场识别语种标签（#aksLang）；
//  2. 双击句子：中文直接知识跟随；非中文先翻成中文显示在原文下方，
//     若该句是问题（原文或译文命中问句规则），再用中文译文发起知识跟随；
//  3. 单句译文持久化到旁车 translations（按 utteranceId）。
// 挂 window.AudioTranslate。
// ============================================================
(function () {
  'use strict';

  const LANG_LABELS = {
    'zh-CN': '中文', 'zh-HK': '粤语', 'en-US': '英语', 'ja-JP': '日语', 'ko-KR': '韩语',
    zh: '中文', en: '英语', ja: '日语', ko: '韩语', auto: '自动识别'
  };
  const pending = {};

  /** 判断文本是否以中文为主（假名/韩文/拉丁字母占比高时视为非中文） */
  function isChineseText(text) {
    const s = String(text || '');
    if (!s) return true;
    if (/[\u3040-\u30ff]/.test(s)) return false;   // 平假名 / 片假名
    if (/[\uac00-\ud7af]/.test(s)) return false;   // 韩文
    const latin = s.replace(/[^A-Za-z]/g, '');
    const cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
    // 拉丁字母数量不少于汉字时视为非中文（容忍中文句内嵌 API / OK 等英文词）
    if (latin.length >= 3 && latin.length >= cjk.length) return false;
    return true;
  }

  function labelOf(lang) {
    const key = String(lang || '');
    return LANG_LABELS[key] || key;
  }

  /** 旁车语种 → 展示文案；auto/缺失或旧旁车默认 zh-CN 时按转写内容校正 */
  function displayLabel(seg) {
    const lang = String(seg?.language || '');
    const text = (seg?.utterances || []).map(u => u.text || '').join(' ').slice(0, 800);
    if (lang && lang !== 'auto' && lang !== 'zh-CN') return labelOf(lang);
    if (/[\u3040-\u30ff]/.test(text)) return '日语';
    if (/[\uac00-\ud7af]/.test(text)) return '韩语';
    if (text && !isChineseText(text)) return '英语';
    if (lang === 'auto') return '自动识别';
    return text ? '中文' : (lang ? labelOf(lang) : '');
  }

  /** 渲染工具栏语种标签 */
  function renderLanguage(ws) {
    const el = document.getElementById('aksLang');
    if (!el) return;
    const label = displayLabel(ws?._segments);
    el.textContent = label ? '语种：' + label : '';
    el.title = '本场识别语种；双击非中文句子可翻译为中文';
    el.classList.toggle('hidden', !label);
  }

  function persist(ws) {
    const E = window.electronAPI;
    const audioPath = ws?._note?.audioPath;
    if (!E?.audioSegmentsSetTranslations || !audioPath) return;
    const translations = ws?._segments?.translations || {};
    E.audioSegmentsSetTranslations({ audioPath, translations }).catch(() => {});
  }

  function askKnowledge(ws, u, idx, questionText) {
    const list = ws?._segments?.utterances || [];
    window.KnowledgeFollow?.ask?.({
      utterance: Object.assign({}, u, { text: questionText || u.text }),
      contextUtterances: list.slice(Math.max(0, idx - 3), idx)
    });
  }

  /** 翻译完成：问题则继续知识跟随，否则仅展示译文 */
  function afterTranslate(ws, u, idx, translated) {
    const KQ = window.KnowledgeQuestion;
    const isQ = KQ ? (KQ.isQuestion(u.text) || KQ.isQuestion(translated)) : /[？?]\s*$/.test(translated || '');
    if (!isQ) {
      ws._toast?.('已翻译为中文（该句不是问题，未发送知识跟随）');
      return;
    }
    askKnowledge(ws, u, idx, translated);
  }

  /** 双击句子入口：目标句必须是问句；非中文先翻译再判断 */
  async function askOrTranslate(ws, u, idx) {
    if (!u || !u.text) return;
    const KQ = window.KnowledgeQuestion;
    if (isChineseText(u.text)) {
      const isQ = KQ ? KQ.isQuestion(u.text) : /[？?]\s*$/.test(u.text);
      if (!isQ) {
        ws._toast?.('这句话不是问题，未发送知识跟随');
        return;
      }
      askKnowledge(ws, u, idx);
      return;
    }
    const seg = ws?._segments;
    if (!seg) return;
    const cached = seg.translations?.[u.id];
    if (cached) {
      afterTranslate(ws, u, idx, cached);
      return;
    }
    const E = window.electronAPI;
    if (!E?.audioTranslateOne) return;
    if (pending[u.id]) return;
    pending[u.id] = true;
    ws._toast?.('正在翻译为中文…');
    try {
      const res = await E.audioTranslateOne({ text: u.text, targetLang: '中文' });
      if (!res || !res.success || !res.text) {
        ws._toast?.('翻译失败：' + ((res && res.error) || '未知错误'));
        return;
      }
      seg.translations = seg.translations || {};
      seg.translations[u.id] = res.text;
      window.AudioTranscript.setTranslations(seg.translations);
      persist(ws);
      afterTranslate(ws, u, idx, res.text);
    } catch (e) {
      ws._toast?.('翻译失败：' + e.message);
    } finally {
      delete pending[u.id];
    }
  }

  window.AudioTranslate = { isChineseText, labelOf, renderLanguage, askOrTranslate };
})();
