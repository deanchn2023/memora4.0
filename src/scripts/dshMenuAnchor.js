/*
 * dshMenuAnchor.js
 *
 * dsh web 工作台菜单锚点兼容垫片（Electron 28 / Chromium 120）。
 *
 * 背景：dsh 0.2.2 的菜单改用 CSS Anchor Positioning（Chrome 125+ 才正式支持）。
 * 内嵌 webview 的 Chromium 120 不认识 anchor-name / anchor() / position-anchor，
 * 菜单 inset 全部失效，退化为 CSS 兜底的 top:12px / left:12px —— 即所有下拉
 * 菜单都堆在页面左上角。
 *
 * 本垫片不启用实验特性、不改 dsh 源码，直接在 guest 主世界按 dsh 的原始语义
 * 用 JS 复算位置：
 *   - 模型菜单：右缘对齐触发器，底边在触发器上方 8px，空间不足翻到下方；
 *   - portal 菜单（工作空间、访问模式、右键菜单等）：按 data-anchor-side /
 *     data-anchor-align 相对触发器定位，右键菜单用点击坐标；越界自动翻转，
 *     并保留 12px 视口边距；
 *   - 二级子菜单（--dsh-submenu-parent）：贴在父项右侧，越界翻到左侧。
 *
 * 注入方式：外层暴露 window.DshMenuAnchorShim.install(webview)，在 webview
 * dom-ready 后调用；内部函数经 toString() 序列化后在 guest 主世界执行。
 * 垫片幂等（每个 document 只安装一次），重复调用安全。
 */
(function () {
  'use strict';

  /*
   * 该函数会被 toString() 注入 guest 主世界执行，
   * 必须完全自包含：不得引用本文件作用域内的任何变量。
   */
  function installDshMenuAnchorShim() {
    'use strict';
    if (window.__memoraDshMenuAnchorInstalled) return;
    window.__memoraDshMenuAnchorInstalled = true;

    var MARGIN = 12;
    var MODEL_GAP = 8;
    var MENU_GAP = 4;

    var last = { x: 0, y: 0, target: null };
    var tracked = [];

    /* 记录最后一次指针目标与坐标：portal 菜单需要靠它反推触发器 */
    function record(ev) {
      try {
        if (ev && typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
          last.x = ev.clientX;
          last.y = ev.clientY;
        }
        if (ev && ev.target && ev.target.nodeType === 1) last.target = ev.target;
      } catch (e) {}
    }
    window.addEventListener('pointerdown', record, true);
    window.addEventListener('mousedown', record, true);
    window.addEventListener('click', record, true);
    window.addEventListener('keydown', function (ev) {
      if (ev && (ev.key === 'Enter' || ev.key === ' ')) record({ clientX: last.x, clientY: last.y, target: ev.target });
    }, true);

    function inlineVar(el, name) {
      var m = (el.getAttribute('style') || '').match(new RegExp(name.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;]+)'));
      return m ? m[1].trim() : '';
    }

    function visible(el) {
      if (!el || !el.isConnected) return false;
      var r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    /* 菜单识别：必须 fixed + 内联 dsh 锚点变量；backing 是纯视觉底层，跳过 */
    function kindOf(el) {
      if (!el || el.nodeType !== 1 || el.hasAttribute('data-menu-backing')) return '';
      var style = el.getAttribute('style') || '';
      if (!style) return '';
      var hasModel = style.indexOf('--dsh-model-anchor') >= 0;
      var hasMenuVar = style.indexOf('--dsh-menu-anchor') >= 0;
      var hasSub = style.indexOf('--dsh-submenu-parent') >= 0;
      if (!hasModel && !hasMenuVar && !hasSub) return '';
      try {
        if (getComputedStyle(el).position !== 'fixed') return '';
      } catch (e) {
        return '';
      }
      if (hasModel && hasMenuVar) return 'model';
      if (hasSub) return 'submenu';
      if (hasMenuVar) return 'portal';
      return '';
    }

    function findModelAnchor(menu) {
      var value = inlineVar(menu, '--dsh-model-anchor');
      if (!value) return null;
      var nodes = document.querySelectorAll('[style*="--dsh-model-anchor"]');
      var best = null;
      var bestScore = Infinity;
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (el === menu || menu.contains(el)) continue;
        if (inlineVar(el, '--dsh-model-anchor') !== value) continue;
        if (!visible(el)) continue;
        var r = el.getBoundingClientRect();
        var score = last.target && el.contains(last.target) ? -1 : Math.abs(r.left - last.x) + Math.abs(r.top - last.y);
        if (score < bestScore) { bestScore = score; best = el; }
      }
      return best;
    }

    function isRoot(el) {
      return !el || el === document.body || el === document.documentElement;
    }

    function findPortalAnchor(menu) {
      var target = last.target;
      if (target && target.isConnected && !menu.contains(target) && !isRoot(target)) {
        var host = target.closest
          ? target.closest('button,[role="menuitem"],[role="button"],[role="tab"],[aria-haspopup]')
          : null;
        if (host && !isRoot(host) && visible(host)) return host;
        if (visible(target)) return target;
      }
      /* 兜底：从已展开控件里找离最后指针最近的一个（排除 body/html） */
      var expanded = document.querySelectorAll('[aria-expanded="true"]');
      var best = null;
      var bestScore = Infinity;
      for (var i = 0; i < expanded.length; i++) {
        if (isRoot(expanded[i]) || !visible(expanded[i])) continue;
        var r = expanded[i].getBoundingClientRect();
        var score = Math.abs(r.left - last.x) + Math.abs(r.top - last.y);
        if (score < bestScore) { bestScore = score; best = expanded[i]; }
      }
      return best;
    }

    function findSubmenuAnchor(menu) {
      var value = inlineVar(menu, '--dsh-submenu-parent');
      if (!value) return null;
      var nodes = document.querySelectorAll('*');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (el === menu || menu.contains(el) || el.contains(menu)) continue;
        var computed = '';
        try { computed = getComputedStyle(el).getPropertyValue('--dsh-submenu-parent').trim(); } catch (e) {}
        if (computed === value && visible(el)) return el;
      }
      return null;
    }

    function clearInsets(el) {
      el.style.removeProperty('top');
      el.style.removeProperty('right');
      el.style.removeProperty('bottom');
      el.style.removeProperty('left');
    }

    function applyBox(el, x, y) {
      clearInsets(el);
      el.style.setProperty('left', Math.round(x) + 'px', 'important');
      el.style.setProperty('top', Math.round(y) + 'px', 'important');
    }

    function clamp(value, min, max) {
      return Math.min(Math.max(value, min), Math.max(min, max));
    }

    function viewport() {
      var root = document.documentElement;
      return { w: root.clientWidth, h: root.clientHeight };
    }

    function placeModel(menu, anchor) {
      /* Chromium 120 中显式 left/top 会压过 right/bottom，统一写绝对 left/top */
      var a = anchor.getBoundingClientRect();
      var vp = viewport();
      var w = menu.offsetWidth || 240;
      var h = menu.offsetHeight || 240;
      var above = a.top - MODEL_GAP - h >= MARGIN;
      var y = above ? a.top - MODEL_GAP - h : a.bottom + MODEL_GAP;
      var x = clamp(a.right - w, MARGIN, vp.w - MARGIN - w);
      applyBox(menu, x, clamp(y, MARGIN, vp.h - MARGIN - h));
    }

    function placePortal(menu) {
      var isContext = menu.hasAttribute('data-context-menu');
      var anchor = findPortalAnchor(menu);
      var a;
      if (isContext) {
        a = { left: last.x, right: last.x, top: last.y, bottom: last.y };
      } else if (anchor) {
        a = anchor.getBoundingClientRect();
      } else {
        return;
      }
      var side = menu.getAttribute('data-anchor-side') || 'bottom';
      var align = menu.getAttribute('data-anchor-align') || 'start';
      var vp = viewport();
      var w = menu.offsetWidth || 160;
      var h = menu.offsetHeight || 160;
      var x;
      var y;
      if (side === 'right') {
        x = a.right + MENU_GAP;
        y = Math.max(MARGIN, a.top);
        if (x + w > vp.w - MARGIN) x = a.left - MENU_GAP - w;
      } else {
        var below = side !== 'top';
        y = below ? a.bottom + MENU_GAP : a.top - MENU_GAP - h;
        if (below && y + h > vp.h - MARGIN) y = a.top - MENU_GAP - h;
        else if (!below && y < MARGIN) y = a.bottom + MENU_GAP;
        x = align === 'end' ? a.right - w : a.left;
      }
      applyBox(menu, clamp(x, MARGIN, vp.w - MARGIN - w), clamp(y, MARGIN, vp.h - MARGIN - h));
    }

    function placeSubmenu(menu) {
      var anchor = findSubmenuAnchor(menu);
      if (!anchor) return;
      var a = anchor.getBoundingClientRect();
      var layout = menu.getAttribute('data-submenu-layout') || 'side';
      var vp = viewport();
      var w = menu.offsetWidth || 163;
      var h = menu.offsetHeight || 200;
      var x;
      var y;
      if (layout === 'page') {
        x = Math.max(MARGIN, a.left);
        y = Math.max(MARGIN, a.top);
      } else {
        x = a.right + MENU_GAP;
        if (x + w > vp.w - MARGIN) x = a.left - MENU_GAP - w;
        y = Math.max(MARGIN, a.top);
      }
      applyBox(menu, clamp(x, MARGIN, vp.w - MARGIN - w), clamp(y, MARGIN, vp.h - MARGIN - h));
    }

    function positionMenu(menu) {
      var kind = kindOf(menu);
      if (!kind) return;
      /* 入场首帧尺寸可能还是 0，等下一帧再量 */
      if (!menu.offsetWidth || !menu.offsetHeight) {
        requestAnimationFrame(function () { positionMenu(menu); });
        return;
      }
      if (kind === 'model') {
        var anchor = findModelAnchor(menu);
        if (!anchor) return;
        placeModel(menu, anchor);
      } else if (kind === 'submenu') {
        placeSubmenu(menu);
      } else {
        placePortal(menu);
      }
      menu.__memoraAnchored = true;
      if (tracked.indexOf(menu) === -1) {
        tracked.push(menu);
        styleObserver.observe(menu, { attributes: true, attributeFilter: ['style'] });
        if (sizeObserver) sizeObserver.observe(menu);
      }
    }

    /* 菜单内容异步撑高（如模型列表加载）时重算，保持贴着触发器 */
    var sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var el = entries[i].target;
        if (!el || !el.isConnected || !el.__memoraAnchored) continue;
        try { positionMenu(el); } catch (e) {}
      }
    }) : null;

    function repositionAll() {
      tracked = tracked.filter(function (el) { return el.isConnected; });
      tracked.forEach(function (el) {
        try {
          if (!kindOf(el) || !el.offsetWidth) return;
          positionMenu(el);
        } catch (e) {}
      });
    }
    window.addEventListener('resize', repositionAll, true);
    window.addEventListener('scroll', repositionAll, true);

    /* React 重渲染若整段重写 style 会丢内联 inset：仅在 inset 被清空时补回 */
    var styleObserver = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var el = records[i].target;
        if (!el || !el.isConnected || !el.__memoraAnchored) continue;
        if (el.style.getPropertyValue('left') || el.style.getPropertyValue('right')) continue;
        try { positionMenu(el); } catch (e) {}
      }
    });

    var observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (node.nodeType !== 1) continue;
          if (kindOf(node)) {
            positionMenu(node);
            continue;
          }
          /* 菜单通常直接挂 body；只对 body 直属新增节点做一次廉价查询 */
          if (node.parentElement === document.body) {
            var found = node.querySelectorAll('[style*="--dsh-menu-anchor"],[style*="--dsh-submenu-parent"]');
            for (var k = 0; k < found.length; k++) {
              if (kindOf(found[k])) positionMenu(found[k]);
            }
          }
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });

    /* 首次注入时页面可能已有打开中的菜单 */
    var existing = document.querySelectorAll('[style*="--dsh-menu-anchor"]');
    for (var i = 0; i < existing.length; i++) {
      if (kindOf(existing[i])) positionMenu(existing[i]);
    }
  }

  window.DshMenuAnchorShim = {
    /**
     * 向 dsh webview 的 guest 主世界注入锚点垫片。
     * @param {Electron.WebviewTag} wv 已挂到 DOM 的 webview
     * @returns {Promise<boolean>}
     */
    install(wv) {
      if (!wv || typeof wv.executeJavaScript !== 'function') return Promise.resolve(false);
      try {
        return Promise.resolve(
          wv.executeJavaScript(';(' + installDshMenuAnchorShim.toString() + ')(); true;', true)
        ).catch((e) => {
          console.warn('[DSH-Web] menu anchor shim inject failed:', e);
          return false;
        });
      } catch (e) {
        console.warn('[DSH-Web] menu anchor shim inject failed:', e);
        return Promise.resolve(false);
      }
    },
  };
})();
