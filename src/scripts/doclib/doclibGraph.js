// ============================================================
// doclibGraph.js — 文档关联图谱（对齐参考③ KNOWLEDGE OS）
//
// 独立渲染模块（不内联 app.js）：
//   左：导航 + 搜索 / 过滤
//   中：元数据驱动 SVG 力导向图（节点 = doc，按 axis 着色）
//   右：Inspector（类型徽标、SHA-256 多路径、Impact Tree）
// 数据全部来自 electronAPI.doclib；仅读取/打开，不移动文件。
// ============================================================

(function () {
  'use strict';

  const CAP = 260;                 // 单帧最多参与布局的节点
  const AXIS_COLOR = {
    customer: '#0a84ff',
    product: '#bf5af2',
    solution: '#30d158',
    note: '#ff9f0a',
    other: '#98989f',
  };

  const DoclibGraph = {
    _host: null,
    _docs: [],          // 当前显示的 doc 视图（_view）
    _allDocs: [],       // 全量（id → name 解析用）
    _edges: [],
    _nodes: [],         // {id,x,y,vx,vy,r,color,label,axis}
    _linkLines: [],     // {s,t}
    _selected: null,
    _query: '',
    _axisFilter: 'all',

    /* ---------------- 生命周期 ---------------- */

    init() { /* show 时按需构建 */ },

    $(sel, root) { return (root || this._host).querySelector(sel); },

    async show() {
      this._host = document.getElementById('dlgHost');
      if (!this._host) return;
      await this._loadData();
      this._renderShell();
      this._buildGraph();
      this._renderNavGroups();
    },

    async _loadData() {
      const [docsEnv, edgesEnv] = await Promise.all([
        window.electronAPI.doclib.list(''),
        window.electronAPI.doclib.edges(),
      ]);
      this._allDocs = docsEnv?.data || [];
      this._edges = edgesEnv?.data || [];
    },

    axisOf(doc) {
      let axis = null;
      for (const p of doc.paths) {
        const a = p.source?.axis;
        if (p.source?.kind === 'taxonomy' && a) {
          if (a === 'customer') return 'customer';
          if (!axis) axis = a;
        }
      }
      if (axis) return axis;
      if (doc.paths.some(p => p.source?.kind === 'note')) return 'note';
      return 'other';
    },

    /* ---------------- 外壳（左/中/右） ---------------- */

    _renderShell() {
      const h = this._host;
      h.innerHTML =
        '<aside class="dlg-nav">' +
          '<div class="dlg-sync">AI SYNCED</div>' +
          '<div class="dlg-search">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
            '<input type="text" id="dlgSearchInput">' +
          '</div>' +
          '<div class="dlg-axis" id="dlgAxis"></div>' +
          '<nav class="dlg-groups" id="dlgGroups"></nav>' +
        '</aside>' +
        '<div class="dlg-canvaswrap">' +
          '<div class="dlg-canvas-head"><span id="dlgMapTitle"></span><span class="dlg-filter">All Nodes</span></div>' +
          '<div class="dlg-canvas" id="dlgCanvas"></div>' +
        '</div>' +
        '<aside class="dlg-inspector" id="dlgInspector"><div class="dlg-insp-empty">' +
          (window.i18n?.t('doclib.graphPickHint') || 'Select a node to inspect') + '</div></aside>';

      const input = this.$('#dlgSearchInput');
      input.placeholder = window.i18n?.t('doclib.graphSearchPh') || 'Global search…';
      let tm;
      input.addEventListener('input', () => {
        clearTimeout(tm);
        tm = setTimeout(() => { this._query = input.value.trim().toLowerCase(); this._buildGraph(); }, 180);
      });

      this._renderAxisFilter();
      this.$('#dlgMapTitle').textContent =
        window.i18n?.t('doclib.graphMapTitle') || 'Knowledge graph map';
    },

    _renderAxisFilter() {
      const wrap = this.$('#dlgAxis');
      const opts = [
        ['all', window.i18n?.t('doclib.graphAll') || 'All'],
        ['customer', window.i18n?.t('doclib.perspCustomer') || 'Customer'],
        ['product', window.i18n?.t('doclib.perspProduct') || 'Product'],
        ['solution', window.i18n?.t('doclib.perspSolution') || 'Solution'],
        ['note', window.i18n?.t('doclib.tabNotes') || 'Notes'],
      ];
      wrap.innerHTML = '';
      opts.forEach(([key, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'dlg-axis-btn' + (this._axisFilter === key ? ' active' : '');
        b.textContent = label;
        b.addEventListener('click', () => { this._axisFilter = key; this._renderAxisFilter(); this._buildGraph(); });
        wrap.appendChild(b);
      });
    },

    _renderNavGroups() {
      // 左导航：Folders & Docs（回到归档 tab）+ 客户/项目快捷过滤
      const nav = this.$('#dlgGroups');
      nav.innerHTML = '';
      const mk = (label, glyph, onClick, active) => {
        const a = document.createElement('a');
        a.className = 'dlg-group' + (active ? ' active' : '');
        a.innerHTML = '<span class="dlg-group-glyph">' + glyph + '</span><span class="dlg-group-label"></span>';
        a.querySelector('.dlg-group-label').textContent = label;
        a.addEventListener('click', onClick);
        nav.appendChild(a);
      };
      mk(window.i18n?.t('doclib.tabArchive') || 'Archive', '🗂', () => {
        window.DoclibView?._switchTab?.('archive');
      });

      // 客户集合（customer 轴节点按客户目录聚合）
      const customers = new Map();
      for (const doc of this._allDocs) {
        const p = doc.paths.find(q => q.source?.kind === 'taxonomy' && q.source.axis === 'customer');
        if (!p) continue;
        const seg = customerNameOf(p.path, doc);
        if (!seg) continue;
        customers.set(seg, (customers.get(seg) || 0) + 1);
      }
      [...customers.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 12)
        .forEach(([name, n]) => {
          mk(name + ' · ' + n, '🏢', () => {
            const inp = this.$('#dlgSearchInput');
            inp.value = name; this._query = name.toLowerCase(); this._buildGraph();
          });
        });
    },

    /* ---------------- 构图 + 布局 ---------------- */

    _buildGraph() {
      // 过滤
      let docs = this._allDocs.filter(d => {
        if (this._axisFilter !== 'all' && this.axisOf(d) !== this._axisFilter) return false;
        if (this._query) {
          if (d.name.toLowerCase().includes(this._query)) return true;
          if (d.hash.startsWith(this._query)) return true;
          return d.paths.some(p => p.path.toLowerCase().includes(this._query));
        }
        return true;
      });
      const truncated = docs.length > CAP;
      docs = docs.slice(0, CAP);

      const idSet = new Set(docs.map(d => d.id));
      this._docs = docs;
      this._nodes = docs.map((d, i) => ({
        id: d.id,
        r: 7,
        color: AXIS_COLOR[this.axisOf(d)] || AXIS_COLOR.other,
        label: d.name,
        abbr: abbrOf(d.name),
        axis: this.axisOf(d),
        x: 0, y: 0, vx: 0, vy: 0,
      }));
      const nodeById = new Map(this._nodes.map(n => [n.id, n]));
      this._linkLines = [];
      for (const e of this._edges) {
        if (e.type === 'attaches') continue; // note→doc 有向边在纯文档图里不连
        if (idSet.has(e.source) && idSet.has(e.target)) {
          this._linkLines.push({ s: e.source, t: e.target, type: e.type });
        }
      }

      const canvas = this.$('#dlgCanvas');
      const W = Math.max(canvas.clientWidth || 600, 300);
      const H = Math.max(canvas.clientHeight || 420, 300);
      this._simulate(W, H);
      this._draw(W, H);

      this.$('.dlg-filter').textContent =
        this._nodes.length + (truncated ? '+' : '') + ' nodes';
    },

    _simulate(W, H) {
      const n = this._nodes;
      // 初始圆形排布
      n.forEach((node, i) => {
        const ang = (i / Math.max(n.length, 1)) * Math.PI * 2;
        node.x = W / 2 + Math.cos(ang) * Math.min(W, H) * 0.32;
        node.y = H / 2 + Math.sin(ang) * Math.min(W, H) * 0.32;
        node.vx = 0; node.vy = 0;
      });
      const byId = new Map(n.map(x => [x.id, x]));
      const links = this._linkLines.map(l => ({ s: byId.get(l.s), t: byId.get(l.t) }))
        .filter(l => l.s && l.t);

      const TICKS = 240;
      for (let k = 0; k < TICKS; k++) {
        const alpha = 1 - k / TICKS;
        // 斥力 O(n^2)
        for (let i = 0; i < n.length; i++) {
          for (let j = i + 1; j < n.length; j++) {
            const a = n[i], b = n[j];
            let dx = a.x - b.x, dy = a.y - b.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 0.01) { dx = Math.random(); dy = Math.random(); d2 = dx * dx + dy * dy; }
            const d = Math.sqrt(d2);
            const force = (1400 * alpha) / d2;
            const fx = (dx / d) * force, fy = (dy / d) * force;
            a.vx += fx; a.vy += fy;
            b.vx -= fx; b.vy -= fy;
          }
        }
        // 弹簧
        for (const l of links) {
          const dx = l.t.x - l.s.x, dy = l.t.y - l.s.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
          const target = 64;
          const force = (d - target) * 0.04 * alpha;
          const fx = (dx / d) * force, fy = (dy / d) * force;
          l.s.vx += fx; l.s.vy += fy;
          l.t.vx -= fx; l.t.vy -= fy;
        }
        // 向心 + 积分
        for (const node of n) {
          node.vx += (W / 2 - node.x) * 0.01 * alpha;
          node.vy += (H / 2 - node.y) * 0.01 * alpha;
          node.vx *= 0.85; node.vy *= 0.85;
          node.x += node.vx; node.y += node.vy;
          node.x = Math.max(20, Math.min(W - 20, node.x));
          node.y = Math.max(20, Math.min(H - 20, node.y));
        }
      }
    },

    _draw(W, H) {
      const canvas = this.$('#dlgCanvas');
      const ns = 'http://www.w3.org/2000/svg';
      canvas.innerHTML = '';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('width', W);
      svg.setAttribute('height', H);
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

      const byId = new Map(this._nodes.map(x => [x.id, x]));
      const gEdges = document.createElementNS(ns, 'g');
      svg.appendChild(gEdges);
      this._linkLines.forEach(l => {
        const a = byId.get(l.s), b = byId.get(l.t);
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
        line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
        line.setAttribute('class', 'dlg-edge' + (l.type === 'same_note' ? ' note' : ''));
        gEdges.appendChild(line);
      });

      const gNodes = document.createElementNS(ns, 'g');
      svg.appendChild(gNodes);
      this._nodes.forEach(node => {
        const c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', node.x); c.setAttribute('cy', node.y);
        c.setAttribute('r', node.id === this._selected ? 9.5 : node.r);
        c.setAttribute('fill', node.color);
        c.setAttribute('class', 'dlg-node' + (node.id === this._selected ? ' selected' : ''));
        c.addEventListener('click', (e) => { e.stopPropagation(); this._select(node.id); });
        c.addEventListener('mousedown', (e) => this._startDrag(e, node, svg, byId));

        const title = document.createElementNS(ns, 'title');
        title.textContent = node.label;
        c.appendChild(title);
        gNodes.appendChild(c);
      });

      // ---- 常显标签：缩写 + 防重叠（选中节点显示完整文件名）----
      const gLabels = document.createElementNS(ns, 'g');
      svg.appendChild(gLabels);
      const placed = []; // {x,y,hw,hh}
      const occupy = (x, y, w, hh) => { placed.push({ x, y, hw: w / 2 + 2, hh }); };
      const collides = (x, y, w, hh) => {
        const hw = w / 2 + 2;
        return placed.some(p =>
          Math.abs(x - p.x) < hw + p.hw && Math.abs(y - p.y) < hh + p.hh);
      };
      const drawText = (node, text, y, cls) => {
        const te = document.createElementNS(ns, 'text');
        te.setAttribute('x', node.x); te.setAttribute('y', y);
        te.setAttribute('class', 'dlg-nlabel' + (cls ? ' ' + cls : ''));
        te.setAttribute('text-anchor', 'middle');
        te.textContent = text;
        gLabels.appendChild(te);
      };

      // 选中节点：完整文件名置于上方，强制占位
      const selNode = this._nodes.find(n => n.id === this._selected);
      if (selNode) {
        const full = selNode.label.length > 28 ? selNode.label.slice(0, 27) + '…' : selNode.label;
        drawText(selNode, full, selNode.y - 14, 'full');
        occupy(selNode.x, selNode.y - 14, labelWidth(full), 6);
      }
      // 其余节点：缩写置于节点下方，重叠则隐藏该标签
      this._nodes.forEach(node => {
        if (node.id === this._selected) return;
        const y = node.y + node.r + 10;
        const w = labelWidth(node.abbr);
        if (collides(node.x, y, w, 6)) return;
        drawText(node, node.abbr, y, 'abbr');
        occupy(node.x, y, w, 6);
      });

      svg.addEventListener('click', () => { this._selected = null; this._draw(W, H); this._clearInspector(); });
      canvas.appendChild(svg);
    },

    _startDrag(e, node, svg, byId) {
      e.preventDefault();
      const pt = svgPoint(svg, e);
      const onMove = (ev) => {
        const p = svgPoint(svg, ev);
        node.x = p.x; node.y = p.y;
        // 更新相连边
        const idx = [...svg.querySelectorAll('.dlg-edge')];
        let k = 0;
        this._linkLines.forEach(l => {
          const a = byId.get(l.s), b = byId.get(l.t);
          const line = idx[k++];
          line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
          line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
        });
        const c = svg.querySelector('.dlg-node.selected') ||
                  [...svg.querySelectorAll('.dlg-node')].find(c => c === ev.target);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        this._draw(svg.viewBox.baseVal.width, svg.viewBox.baseVal.height);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },

    /* ---------------- Inspector ---------------- */

    _select(docId) {
      this._selected = docId;
      const doc = this._allDocs.find(d => d.id === docId);
      if (!doc) return;
      const canvas = this.$('#dlgCanvas');
      this._draw(canvas.clientWidth, canvas.clientHeight);
      this._renderInspector(doc);
    },

    async _renderInspector(doc) {
      const insp = this.$('#dlgInspector');
      const typeBadge = doc.type ? doc.type.toUpperCase() : 'DOC';
      const axisLabel = axisText(this.axisOf(doc));
      const libRoot = (await window.electronAPI.doclib.getConfig())?.data?.libraryRoot || '';

      const multipath = doc.paths.map(p => {
        let rel = p.path;
        if (libRoot && p.path.startsWith(libRoot)) rel = p.path.slice(libRoot.length);
        const lost = p.present === false;
        return '<div class="dlg-path' + (lost ? ' lost' : '') + '">' +
          escHtml(rel) + (lost ? ' <span class="dlg-path-lost">· missing</span>' : '') + '</div>';
      }).join('');

      insp.innerHTML =
        '<div class="dlg-insp-head">' +
          '<div class="dlg-insp-name"></div>' +
          '<span class="dlg-insp-badge axis-' + this.axisOf(doc) + '">' + axisLabel + '</span>' +
          '<span class="dlg-insp-badge type">' + escHtml(typeBadge) + '</span>' +
        '</div>' +
        '<div class="dlg-insp-section">' +
          '<div class="dlg-insp-k">' + (window.i18n?.t('doclib.graphHash') || 'SHA-256 MULTI-PATH HASH') + '</div>' +
          '<div class="dlg-hash" id="dlgHash" title="copy">' + escHtml(doc.hash) + '</div>' +
        '</div>' +
        '<div class="dlg-insp-section">' +
          '<div class="dlg-insp-k">' + (window.i18n?.t('doclib.graphPaths') || 'MULTI-PATHS') + ' (' + doc.paths.length + ')</div>' +
          multipath +
        '</div>' +
        '<div class="dlg-insp-section">' +
          '<div class="dlg-insp-k">' + (window.i18n?.t('doclib.graphSummary') || 'AI SUMMARY & IMPACT') + '</div>' +
          '<div class="dlg-ai">' + (window.i18n?.t('doclib.graphSummaryHint') || 'Run AI analysis to populate summary.') + '</div>' +
        '</div>' +
        '<div class="dlg-insp-section">' +
          '<div class="dlg-insp-k">' + (window.i18n?.t('doclib.graphImpact') || 'IMPACT TREE') + '</div>' +
          '<div class="dlg-impact" id="dlgImpact"></div>' +
        '</div>';

      this.$('.dlg-insp-name', insp).textContent = doc.name;

      this.$('#dlgHash', insp).addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(doc.hash);
          window.App?.showToast?.(window.i18n?.t('doclib.hashCopied') || 'Hash copied', 'success');
        } catch (e) {}
      });

      this._renderImpact(doc);
    },

    async _renderImpact(doc) {
      const box = this.$('#dlgImpact');
      const r = await window.electronAPI.doclib.impact(doc.id, 3);
      const levels = r?.data?.levels || [];
      if (!levels.length) { box.textContent = '—'; return; }
      const nameOf = (id) => {
        const d = this._allDocs.find(x => x.id === id);
        return d ? d.name : null;
      };
      box.innerHTML = '';
      levels.forEach((ids, depth) => {
        const row = document.createElement('div');
        row.className = 'dlg-impact-level';
        const depthTag = document.createElement('span');
        depthTag.className = 'dlg-impact-depth';
        depthTag.textContent = 'L' + depth;
        row.appendChild(depthTag);
        const items = document.createElement('span');
        items.className = 'dlg-impact-items';
        ids.forEach(id => {
          const nm = nameOf(id);
          const chip = document.createElement('span');
          chip.className = 'dlg-impact-chip' + (nm ? '' : ' isnote');
          chip.textContent = nm ? (nm.length > 22 ? nm.slice(0, 21) + '…' : nm) :
            ('note ' + id.toString().slice(-5));
          chip.title = nm || id;
          if (nm) chip.addEventListener('click', () => this._select(id));
          else chip.addEventListener('click', () => window.App?.editNote?.(id));
          items.appendChild(chip);
        });
        row.appendChild(items);
        box.appendChild(row);
      });
    },

    _clearInspector() {
      const insp = this.$('#dlgInspector');
      if (insp) insp.innerHTML = '<div class="dlg-insp-empty">' +
        (window.i18n?.t('doclib.graphPickHint') || 'Select a node to inspect') + '</div>';
    },
  };

  /* ---------------- helpers ---------------- */

  function axisText(axis) {
    const map = {
      customer: window.i18n?.t('doclib.perspCustomer') || 'Customer',
      product: window.i18n?.t('doclib.perspProduct') || 'Product',
      solution: window.i18n?.t('doclib.perspSolution') || 'Solution',
      note: window.i18n?.t('doclib.tabNotes') || 'Note',
      other: 'Doc',
    };
    return map[axis] || 'Doc';
  }

  // 从 taxonomy customer 路径解析客户目录名：<lib>/<客户>/...
  function customerNameOf(p) {
    const parts = String(p || '').split('/').filter(Boolean);
    if (parts.length < 2) return '';
    // 去掉开头可能的盘符/根，客户段取倒数定位：使用 source 结构难以还原，
    // 这里取「客户」语义：若含「客户」段则其后一段，否则取首段。
    const i = parts.indexOf('客户');
    if (i >= 0 && parts[i + 1]) return parts[i + 1];
    // 归档 library 根下第一级即客户
    return parts[0] || '';
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // CJK / 日韩字符判定
  const CJK_RE = /[一-鿿぀-ヿ가-힯]/;

  // 文件名 → 简短缩写（去扩展名；CJK 取前 3 字，拉丁取首字母或前 4 字符）
  function abbrOf(name) {
    const base = String(name || '').replace(/\.[^.]+$/, '').trim();
    if (!base) return '?';
    const cjk = base.match(/[一-鿿぀-ヿ가-힯]/g);
    if (cjk) return cjk.slice(0, 3).join('');
    const words = base.split(/[\s_\-.,()[\]{}]+/).filter(Boolean);
    if (words.length >= 2)
      return words.map(w => w[0]).join('').slice(0, 3).toUpperCase();
    return base.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || '?';
  }

  // 标签像素宽估计（CJK 更宽）
  function labelWidth(s) {
    let w = 0;
    for (const ch of String(s)) w += CJK_RE.test(ch) ? 9 : 5.6;
    return w;
  }

  function svgPoint(svg, ev) {
    const rect = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    const scaleX = vb.width / rect.width, scaleY = vb.height / rect.height;
    return {
      x: (ev.clientX - rect.left) * scaleX,
      y: (ev.clientY - rect.top) * scaleY,
    };
  }

  window.DoclibGraph = DoclibGraph;
  document.addEventListener('DOMContentLoaded', () =>
    window.ModuleRegistry?.register?.('doclibGraph', DoclibGraph, { order: 119 }));
})();
