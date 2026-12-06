// ============================================================
// knowledgeQuestion.js — 问句识别 / 归一化 / 相似去重 / 冷却与配额
//
// 只在稳定句闭合时调用；纯函数 + 有状态 guard，不依赖主入口。
// ============================================================
(function () {
  'use strict';

  var QUESTION_WORDS = [
    '什么', '为什么', '怎么', '如何', '是否', '能否', '请问', '多少',
    '哪', '谁', '何时', '多久', '可不可以', '有没有'
  ];
  var PUNCT_RE = /[\s，。！？!?；;：:、“”‘’"'（）()【】\[\]{}<>《》…—\-·,.]/g;

  function compact(text) {
    return String(text == null ? '' : text).replace(PUNCT_RE, '');
  }

  function isQuestion(text) {
    var raw = String(text || '').trim();
    if (!raw) return false;
    if (compact(raw).length < 6) return false;
    if (/[？?]\s*$/.test(raw)) return true;
    // 英文问句：疑问词开头（Wh- / Do / Does / Did / Can / Could / Is / Are / Will / Should...）
    if (/^(what|why|how|when|where|who|which|whose|do|does|did|can|could|is|are|was|were|will|would|should|shall|may|might)\b/i.test(raw)) {
      return true;
    }
    // 日语问句：句末礼貌体疑问（ですか / ますか / でしょうか 等）
    if (/(ですか|ますか|でしょうか|でしょう|ですかね|かな|かしら)\s*[？?]?$/.test(raw)) return true;
    // 韩语问句：句末疑问终结（…까 / 나요 / 죠 / 인가요 等）
    if (/(까|나요|죠|인가요|은가요|냐고요)\s*[?.!]?$/.test(raw)) return true;
    // 中文疑问词
    for (var i = 0; i < QUESTION_WORDS.length; i++) {
      if (raw.indexOf(QUESTION_WORDS[i]) >= 0) return true;
    }
    return false;
  }

  function normalize(text) {
    return compact(text).toLowerCase();
  }

  function bigrams(s) {
    var out = [];
    for (var i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
    return out;
  }

  /** Dice 相似度（字符 bigram），0~1 */
  function similarity(a, b) {
    var x = normalize(a);
    var y = normalize(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (x.length < 2 || y.length < 2) return x === y ? 1 : 0;
    var bx = bigrams(x);
    var by = bigrams(y);
    var map = {};
    bx.forEach(function (g) { map[g] = (map[g] || 0) + 1; });
    var hit = 0;
    by.forEach(function (g) {
      if (map[g] > 0) { hit++; map[g]--; }
    });
    return (2 * hit) / (bx.length + by.length);
  }

  /**
   * 自动触发守卫。
   * opts: { cooldownMs, maxAuto, sameSpeakerMs, recentSize, similarThreshold }
   */
  function createGuard(opts) {
    var cfg = Object.assign({
      cooldownMs: 15000,
      maxAuto: 12,
      sameSpeakerMs: 10000,
      recentSize: 3,
      similarThreshold: 0.85
    }, opts || {});
    var lastAt = 0;
    var count = 0;
    var recent = [];
    var speakerLast = {};

    return {
      /** 判断并占用一次自动回答名额；返回 true 表示应当提问 */
      check: function (utterance, now) {
        var t = Number(now) || Date.now();
        if (!utterance || !isQuestion(utterance.text)) return false;
        if (count >= cfg.maxAuto) return false;
        if (lastAt && t - lastAt < cfg.cooldownMs) return false;
        var spk = utterance.speakerId || '__single__';
        if (speakerLast[spk] && t - speakerLast[spk] < cfg.sameSpeakerMs) return false;
        var n = normalize(utterance.text);
        for (var i = 0; i < recent.length; i++) {
          if (similarity(n, recent[i]) > cfg.similarThreshold) return false;
        }
        lastAt = t;
        count += 1;
        speakerLast[spk] = t;
        recent.push(n);
        if (recent.length > cfg.recentSize) recent.shift();
        return true;
      },
      reset: function () {
        lastAt = 0;
        count = 0;
        recent = [];
        speakerLast = {};
      },
      stats: function () {
        return { count: count, max: cfg.maxAuto, cooldownMs: cfg.cooldownMs };
      },
      setLimit: function (n) {
        var v = Number(n);
        if (v > 0) cfg.maxAuto = v;
      }
    };
  }

  window.KnowledgeQuestion = {
    isQuestion: isQuestion,
    normalize: normalize,
    similarity: similarity,
    createGuard: createGuard
  };
})();
