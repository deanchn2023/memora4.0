'use strict';

/**
 * 对话页「最近执行任务」：深度执行读取最近 DSH 会话，豆包工作读取最近豆包任务。
 * 两种模式都只展示最近 6 条。
 */

window.PanelChatRecent = (function () {
  const { el, icon } = window.PanelChatDom;
  const LIMIT = 6;

  function ui() {
    return window.PanelDoubaoUI || null;
  }

  function chip(status) {
    const u = ui();
    if (u && u.chip) return u.chip(status);
    return el('span', 'chip', status || '');
  }

  function fmtWhen(iso) {
    const u = ui();
    return u && u.fmtWhen ? u.fmtWhen(iso) : '';
  }

  function fmtDuration(ms) {
    const u = ui();
    return u && u.fmtDuration ? u.fmtDuration(ms) : '';
  }

  function fmtAgo(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    const diff = Date.now() - t;
    if (diff < 60e3) return '刚刚';
    if (diff < 36e5) return `${Math.floor(diff / 60e3)} 分钟前`;
    if (diff < 864e5) return `${Math.floor(diff / 36e5)} 小时前`;
    return fmtWhen(iso);
  }

  function timeOf(iso) {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? t : 0;
  }

  function create(opts) {
    const options = opts || {};
    const api = options.api;
    const onOpenSession = options.onOpenSession || function () {};
    const onHint = options.onHint || function () {};
    let lastBox = null;
    let lastMode = 'quick';
    let lastSig = '';
    let timer = null;
    let seq = 0;

    function rowEl(row) {
      const item = el('button', 'recent-item');
      item.type = 'button';
      const ico = el('span', `recent-ico ${row.tone || ''}`);
      ico.appendChild(icon(row.icon || 'bolt'));
      item.appendChild(ico);
      const main = el('span', 'recent-main');
      main.appendChild(el('span', 'recent-title', row.title || '未命名任务'));
      if (row.meta) main.appendChild(el('span', 'recent-meta', row.meta));
      item.appendChild(main);
      if (row.status) item.appendChild(chip(row.status));
      item.addEventListener('click', async () => {
        try {
          await row.open();
        } catch (_) {
          onHint('打开任务失败');
        }
      });
      return item;
    }

    function paint(list, rows, emptyText) {
      list.innerHTML = '';
      if (!rows.length) {
        list.appendChild(el('div', 'recent-empty', emptyText));
        return;
      }
      rows.slice(0, LIMIT).forEach((row) => list.appendChild(rowEl(row)));
    }

    function deepRows(data) {
      const rows = data && Array.isArray(data.deepRecent) ? data.deepRecent : [];
      return rows.map((r) => ({
        tone: 'deep',
        icon: 'bolt',
        title: r.title || '深度执行',
        meta: [fmtAgo(r.updatedAt), r.messageCount ? `${r.messageCount} 条消息` : ''].filter(Boolean).join(' · '),
        open: () => onOpenSession({ id: r.id, title: r.title || '深度执行' }),
      }));
    }

    function doubaoRows(data) {
      const tasks = data && Array.isArray(data.tasks) ? data.tasks : [];
      const live = data && Array.isArray(data.desktop) ? data.desktop : [];
      const liveIds = new Set(live.map((t) => String(t.id)));
      const archived = tasks.filter((t) => t.source === 'desktop' && t.sessionId && !liveIds.has(String(t.sessionId)));
      const cli = tasks.filter((t) => t.source !== 'desktop')
        .sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));

      // 桌面端侧栏顺序按项目分组、不是时间轴：按服务端完成时间重排，运行中的置顶
      const liveSorted = live.slice().sort((a, b) => {
        const run = (b.running ? 1 : 0) - (a.running ? 1 : 0);
        if (run) return run;
        return (Number(b.stoppedAt) || 0) - (Number(a.stoppedAt) || 0);
      });
      const deskRows = liveSorted.map((t) => {
        const count = Array.isArray(t.artifacts) ? t.artifacts.length : (t.artifactsCount || 0);
        const when = Number(t.stoppedAt) ? fmtWhen(t.stoppedAt) : '';
        return {
          tone: 'doubao',
          icon: 'doc',
          title: t.title || t.id,
          meta: ['桌面端', when, t.turns ? `${t.turns} 轮` : '', count ? `${count} 个输出物` : ''].filter(Boolean).join(' · '),
          status: t.running ? 'running' : 'done',
          open: async () => {
            const r = await api.doubaoOpenDesktop({ sessionId: t.id });
            if (!r || !r.ok) onHint('没有定位到豆包工作会话，请先打开豆包工作');
          },
        };
      });
      archived.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt)).forEach((t) => {
        deskRows.push({
          tone: 'doubao',
          icon: 'doc',
          title: t.title || t.id,
          meta: ['桌面端 · 已归档', fmtWhen(t.createdAt)].filter(Boolean).join(' · '),
          status: 'done',
          open: () => api.doubaoOpen({ taskId: t.id, action: 'workspace' }),
        });
      });

      const cliRows = cli.map((t) => ({
        tone: 'doubao',
        icon: 'doc',
        title: t.title || t.id,
        meta: [fmtWhen(t.createdAt), t.durationMs ? fmtDuration(t.durationMs) : '',
          t.artifactsCount ? `${t.artifactsCount} 个产物` : ''].filter(Boolean).join(' · '),
        status: t.status,
        open: async () => {
          const r = await api.doubaoOpen({ taskId: t.id, action: 'summary' });
          if (!r || !r.ok) await api.doubaoOpen({ taskId: t.id, action: 'workspace' });
        },
      }));

      // 桌面端与 CLI 交替展示，避免一侧任务多时另一侧完全看不到
      const rows = [];
      for (let i = 0; rows.length < LIMIT && (i < deskRows.length || i < cliRows.length); i += 1) {
        if (i < deskRows.length) rows.push(deskRows[i]);
        if (rows.length < LIMIT && i < cliRows.length) rows.push(cliRows[i]);
      }
      return rows;
    }

    function dataSig(rows) {
      return rows.map((r) => `${r.title}|${r.meta || ''}|${r.status || ''}`).join('§');
    }

    function stopTimer() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    }

    // 面板常驻不重建：可见时每 5 秒轻量刷新，保证「最近执行任务」跟到最新
    function startTimer() {
      if (timer) return;
      timer = setInterval(() => {
        if (!lastBox || !lastBox.isConnected) { stopTimer(); return; }
        if (document.hidden) return;
        refresh();
      }, 5000);
    }

    function load(box, mode, initial) {
      const list = box && box.querySelector('.recent-list');
      if (!list) return;
      const my = ++seq;
      const fail = (text) => {
        if (my !== seq) return;
        lastSig = '';
        list.innerHTML = '';
        list.appendChild(el('div', 'recent-empty', text));
      };
      const apply = (rows, emptyText) => {
        if (my !== seq) return;
        const sig = dataSig(rows);
        // 定时刷新只在数据变化时重绘，避免无谓重建 DOM
        if (!initial && sig === lastSig) return;
        lastSig = sig;
        paint(list, rows, emptyText);
      };

      if (mode === 'deep') {
        if (!api.chatHistory) { fail('当前版本不支持读取深度执行记录'); return; }
        api.chatHistory({}).then((data) => apply(deepRows(data), '还没有深度执行记录，在下方描述任务即可。'))
          .catch(() => fail('读取深度执行记录失败'));
        return;
      }

      if (!api.doubaoList) { fail('当前版本不支持读取豆包任务'); return; }
      api.doubaoList({ limit: 100 }).then((data) => apply(doubaoRows(data), '还没有豆包任务，在下方描述任务即可。'))
        .catch(() => fail('读取豆包任务失败'));
    }

    function render(box, mode) {
      stopTimer();
      lastBox = box;
      lastMode = mode;
      lastSig = '';
      if (!box) return;
      if (mode !== 'deep' && mode !== 'doubao') {
        box.innerHTML = '';
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.innerHTML = '';
      const head = el('div', 'recent-head');
      head.appendChild(el('b', '', '最近执行任务'));
      head.appendChild(el('span', '', `最近 ${LIMIT} 条`));
      box.appendChild(head);
      const list = el('div', 'recent-list');
      list.appendChild(el('div', 'recent-empty', '读取最近任务…'));
      box.appendChild(list);
      load(box, mode, true);
      startTimer();
    }

    function refresh() {
      if (!lastBox || !lastBox.isConnected) { stopTimer(); return; }
      load(lastBox, lastMode, false);
    }

    return { render, refresh };
  }

  return { create, LIMIT };
})();
