'use strict';

/**
 * 面板头像：跟随当前桌宠形象
 *
 * 形象目录由主进程 pet:get-config 的 avatarDir 决定（空串表示 pet/assets 根目录），
 * 统一取 pet-idle.png。缺图先回退内置默认形象，仍失败再回退内联 SVG，界面不留空。
 * 面板关闭即销毁、每次打开重新加载，因此初始化读取一次即可与桌宠一致；
 * 额外监听窗口聚焦/可见性变化，覆盖「面板开着时去设置里换形象」的场景。
 */

window.PanelAvatar = (function () {
  // 每个形象的取景参数：s 为放大倍数，(x, y) 为要居中的人脸位置（图片百分比）
  const FOCUS = {
    doujie: { s: 3, x: 54, y: 24 },
    xiaoyi: { s: 1.8, x: 50, y: 27 },
  };
  const DEFAULT_ID = 'doujie';
  const DEFAULT_DIR = 'doujie';
  const FALLBACK_SRC = '../pet/assets/pet-idle.png';

  let api = null;
  let state = { id: DEFAULT_ID, dir: DEFAULT_DIR };

  function srcOf(dir) {
    return dir ? `../pet/assets/${dir}/pet-idle.png` : FALLBACK_SRC;
  }

  function focusOf(id) {
    return FOCUS[id] || { s: 2.2, x: 50, y: 28 };
  }

  function svgFallback(img) {
    const wrap = img.closest('.ava');
    if (!wrap) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ava-fallback');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#i-ava');
    svg.appendChild(use);
    wrap.replaceChildren(svg);
  }

  function onImgError(e) {
    const img = e.currentTarget;
    if (!img) return;
    // 真实形象缺失时先退到内置默认形象，再失败才用 SVG 兜底
    if (!img.dataset.avaFallback) {
      img.dataset.avaFallback = '1';
      img.src = FALLBACK_SRC;
      return;
    }
    svgFallback(img);
  }

  function apply(img, next) {
    if (!img.dataset.avaBound) {
      img.dataset.avaBound = '1';
      img.addEventListener('error', onImgError);
    }
    const wrap = img.closest('.ava');
    const focus = focusOf(next.id);
    if (wrap) {
      wrap.style.setProperty('--ava-s', String(focus.s));
      wrap.style.setProperty('--ava-x', `${focus.x}%`);
      wrap.style.setProperty('--ava-y', `${focus.y}%`);
    }
    const src = srcOf(next.dir);
    if (img.getAttribute('src') !== src) img.src = src;
    img.alt = '';
    img.draggable = false;
  }

  function applyAll(next) {
    document.querySelectorAll('img[data-pet-ava]').forEach((img) => apply(img, next));
  }

  /** 创建头像容器（span.ava + img），供对话消息动态插入 */
  function el(cls) {
    const wrap = document.createElement('span');
    wrap.className = cls ? `ava ${cls}` : 'ava';
    wrap.setAttribute('aria-hidden', 'true');
    const img = document.createElement('img');
    img.className = 'ava-img';
    img.setAttribute('data-pet-ava', '');
    wrap.appendChild(img);
    apply(img, state);
    return wrap;
  }

  async function refresh() {
    if (!api || typeof api.getPetConfig !== 'function') return;
    let cfg = null;
    try { cfg = await api.getPetConfig(); } catch (_) { return; }
    if (!cfg) return;
    const id = cfg.avatar ? String(cfg.avatar) : DEFAULT_ID;
    const dir = typeof cfg.avatarDir === 'string' ? cfg.avatarDir : (id === DEFAULT_ID ? DEFAULT_DIR : id);
    state = { id, dir };
    applyAll(state);
  }

  function init(opts) {
    api = opts && opts.api ? opts.api : null;
    applyAll(state);
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }

  return { init, el };
})();
