'use strict';

/**
 * 豆包任务列表：筛选、排序、任务卡片与桌面端会话。
 * 默认时间正序（最新在最底层）；产物按需展开，详情懒加载并缓存。
 */

(function () {
  function create(opts) {
    const options = opts || {};
    const api = options.api;
    const ui = window.PanelDoubaoUI;
    const el = ui.el;
    const btn = ui.btn;
    const onHint = options.onHint || function () {};
    const refresh = options.refresh || function () {};

    const expanded = new Set();
    const detailCache = new Map();
    const filters = { query: '', status: 'all', archived: 'all', sort: 'time-desc' };
    const PAGE_SIZE = 10;
    const limits = { desktop: PAGE_SIZE, cli: PAGE_SIZE };
    const totals = { desktop: 0, cli: 0 };
    const REMOVED_KEY = 'memora.doubao.removedDesktop';
    let activeList = 'desktop';
    let tabsEl = null;
    let listEl = null;

    function removedSet() {
      try {
        const raw = JSON.parse(localStorage.getItem(REMOVED_KEY) || '[]');
        return new Set(Array.isArray(raw) ? raw.map(String) : []);
      } catch (_) {
        return new Set();
      }
    }

    function hideDesktop(sessionId) {
      try {
        const set = removedSet();
        set.add(String(sessionId));
        localStorage.setItem(REMOVED_KEY, JSON.stringify([...set]));
      } catch (_) { /* 本地存储不可用时仅本次生效 */ }
    }

    /** 两段式删除按钮：第一次点击进入确认态，3 秒内再点执行 */
    function dangerBtn(label, confirmLabel, onConfirm) {
      const b = el('button', 'ghost', label);
      let armed = false;
      let timer = null;
      b.addEventListener('click', async () => {
        if (!armed) {
          armed = true;
          b.textContent = confirmLabel;
          b.classList.add('danger');
          timer = setTimeout(() => {
            armed = false;
            b.textContent = label;
            b.classList.remove('danger');
          }, 3000);
          return;
        }
        clearTimeout(timer);
        b.disabled = true;
        await onConfirm();
      });
      return b;
    }

    function applyFilters(tasks) {
      let rows = tasks.slice();
      const q = filters.query.trim().toLowerCase();
      if (q) {
        rows = rows.filter((t) => String(t.title || '').toLowerCase().includes(q)
          || String(t.id || '').toLowerCase().includes(q));
      }
      if (filters.status !== 'all') rows = rows.filter((t) => t.status === filters.status);
      if (filters.archived === 'archived') rows = rows.filter((t) => t.archived);
      else if (filters.archived === 'active') rows = rows.filter((t) => !t.archived);

      const time = (t) => Date.parse(t.createdAt || '') || 0;
      const byName = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
      switch (filters.sort) {
        case 'time-desc': rows.sort((a, b) => time(b) - time(a) || byName(a, b)); break;
        case 'name-asc': rows.sort(byName); break;
        case 'name-desc': rows.sort((a, b) => byName(b, a)); break;
        default: rows.sort((a, b) => time(a) - time(b) || byName(a, b));
      }
      return rows;
    }

    function renderArtifacts(task, container, detail) {
      container.innerHTML = '';
      const items = (detail && detail.artifacts) || [];
      if (!items.length) {
        container.appendChild(ui.empty('这个任务没有新增产物（输出正文见摘要）。'));
        return;
      }
      for (const a of items) {
        const row = el('div', 'db-artifact');
        row.appendChild(el('span', 'db-artifact-name', a.rel || a.name || '输出物'));
        if (a.external && a.url) {
          row.appendChild(btn('打开链接', () => api.doubaoOpenLink({ url: a.url })));
        } else if (a.rel) {
          row.appendChild(btn('打开', () => api.doubaoOpen({ taskId: task.id, action: 'artifact', rel: a.rel })));
          row.appendChild(btn('定位', () => api.doubaoOpen({ taskId: task.id, action: 'artifact', rel: a.rel, reveal: true })));
        }
        container.appendChild(row);
      }
    }

    function taskMeta(t) {
      const parts = [];
      if (t.createdAt) parts.push(ui.fmtWhen(t.createdAt));
      if (t.durationMs) parts.push(ui.fmtDuration(t.durationMs));
      if (t.source === 'desktop') parts.push('桌面端归档');
      if (t.attachmentsCount) parts.push(`${t.attachmentsCount} 个附件`);
      if (t.artifactsCount) parts.push(`${t.artifactsCount} 个产物`);
      if (t.archived) parts.push('已归档');
      if (t.exitCode != null && t.status === 'failed') parts.push(`exit ${t.exitCode}`);
      return parts.join(' · ');
    }

    function renderTask(t) {
      const item = el('div', 'queue-item');

      const head = el('div', 'queue-head');
      head.appendChild(el('div', 'queue-title', t.title || t.id));
      head.appendChild(ui.chip(t.status));
      item.appendChild(head);

      const meta = taskMeta(t);
      if (meta) item.appendChild(el('div', 'db-meta', meta));
      if (t.error) item.appendChild(el('div', 'db-error', t.error));

      if (t.status === 'waiting_approval') {
        const box = el('div', 'db-approval');
        box.appendChild(el('div', 'db-approval-text', t.approvalQuestion || '豆包正在请求授权，请选择允许或拒绝。'));
        const actions = el('div', 'queue-actions');
        const decide = async (allow) => {
          const r = await api.doubaoApprove({ taskId: t.id, allow });
          if (!r || !r.ok) onHint((r && (r.hint || r.error)) || '审批失败');
          refresh();
        };
        actions.appendChild(btn('允许', () => decide(true), true));
        actions.appendChild(btn('拒绝', () => decide(false)));
        actions.appendChild(btn('取消任务', async () => {
          await api.doubaoCancel({ taskId: t.id });
          refresh();
        }));
        box.appendChild(actions);
        item.appendChild(box);
      }

      const actions = el('div', 'queue-actions');
      const running = t.status === 'running' || t.status === 'starting' || t.status === 'waiting_approval';

      if (running) {
        actions.appendChild(btn('取消', async () => {
          await api.doubaoCancel({ taskId: t.id });
          refresh();
        }));
      } else {
        actions.appendChild(btn('打开工作区', () => api.doubaoOpen({ taskId: t.id, action: 'workspace' })));
        if (!t.archived) {
          actions.appendChild(btn('归档到文档库', async () => {
            const r = await api.doubaoArchive({ taskId: t.id });
            onHint(r && r.ok ? `已归档：${t.title || t.id}（5 秒内完成索引）` : `归档失败：${(r && r.error) || '未知错误'}`);
            refresh();
          }));
        }
        actions.appendChild(btn('摘要', () => api.doubaoOpen({ taskId: t.id, action: 'summary' })));
      }

      if (t.artifactsCount > 0) {
        actions.appendChild(btn(expanded.has(t.id) ? '收起产物' : '查看产物', () => {
          if (expanded.has(t.id)) expanded.delete(t.id);
          else expanded.add(t.id);
          refresh();
        }));
      }

      if (!running) {
        actions.appendChild(dangerBtn('删除', '确认删除', async () => {
          const r = await api.doubaoDelete({ taskId: t.id });
          if (r && r.ok) {
            detailCache.delete(t.id);
            expanded.delete(t.id);
            onHint(`已删除：${t.title || t.id}（已移到废纸篓）`);
          } else {
            onHint(`删除失败：${(r && (r.hint || r.error)) || '未知错误'}`);
          }
          refresh();
        }));
      }

      item.appendChild(actions);

      if (expanded.has(t.id) && t.artifactsCount > 0) {
        const box = el('div', 'db-artifacts');
        item.appendChild(box);
        const cached = detailCache.get(t.id);
        if (cached) {
          renderArtifacts(t, box, cached);
        } else {
          box.appendChild(ui.empty('加载产物…'));
          api.doubaoDetail({ taskId: t.id }).then((detail) => {
            detailCache.set(t.id, detail);
            if (box.isConnected && expanded.has(t.id)) renderArtifacts(t, box, detail);
          }).catch(() => {});
        }
      }
      return item;
    }

    function renderDesktop(row) {
      const t = row.task || row;
      const archived = !!row.archived;
      const sessionId = t.sessionId || t.id;
      const item = el('div', 'queue-item');
      const head = el('div', 'queue-head');
      head.appendChild(el('div', 'queue-title', t.title || t.id));
      head.appendChild(ui.chip(t.running ? 'running' : 'done'));
      item.appendChild(head);

      const parts = [];
      const when = Number(t.stoppedAt) || Date.parse(t.stoppedAt || '') || 0;
      if (when) parts.push(ui.fmtWhen(when));
      const elapsed = t.elapsed || t.durationMs;
      if (elapsed) parts.push(ui.fmtDuration(elapsed));
      if (t.turns) parts.push(`${t.turns} 轮`);
      const count = Array.isArray(t.artifacts) ? t.artifacts.length : (t.artifactsCount || 0);
      if (count) parts.push(`${count} 个输出物`);
      if (archived) parts.push('已归档');
      if (parts.length) item.appendChild(el('div', 'db-meta', parts.join(' · ')));

      const actions = el('div', 'queue-actions');
      actions.appendChild(btn('在豆包中打开', async () => {
        const r = await api.doubaoOpenDesktop({ sessionId });
        if (!r || !r.ok) {
          onHint(r && r.reason === 'session-not-found'
            ? '这个会话已不在豆包工作侧栏里'
            : '没有定位到豆包工作会话，请先打开豆包工作');
        }
      }));
      // 只有豆包工作里仍在的会话才能重新读取产物；离线归档记录重归档会覆盖掉已有连接
      if (row.kind === 'live') {
        actions.appendChild(btn(archived ? '重新归档' : '归档到文档库', async () => {
          const r = await api.doubaoArchiveDesktop({ sessionId, title: t.title });
          if (r && r.ok) {
            const linked = r.linked || 0;
            const links = r.links || 0;
            if (r.kept) {
              onHint(`「${t.title || t.id}」当前页面没有新输出，已保留原有 ${r.artifactsCount || 0} 个连接`);
            } else {
              onHint(linked || links
                ? `已归档「${t.title || t.id}」：连接 ${linked} 个原始文件、${links} 个链接`
                : `已归档「${t.title || t.id}」：当前没有可连接的输出物，产物出现后重新归档`);
            }
          } else {
            onHint(`归档失败：${(r && r.error) || '未知错误'}`);
          }
          refresh();
        }));
      }
      actions.appendChild(dangerBtn('移除', '确认移除', () => {
        hideDesktop(sessionId);
        onHint(`已从列表移除：${t.title || sessionId}（不影响豆包工作里的会话）`);
        refresh();
      }));
      item.appendChild(actions);
      return item;
    }

    /** 桌面端会话 + 已归档但会话已消失的记录，统一参与筛选/排序 */
    function desktopRows(data, archivedIds) {
      const live = (data && Array.isArray(data.desktop)) ? data.desktop : [];
      const all = (data && Array.isArray(data.tasks)) ? data.tasks : [];
      const archivedRecs = all.filter((t) => t.source === 'desktop' && t.sessionId);
      const bySession = new Map(archivedRecs.map((t) => [String(t.sessionId), t]));
      const liveIds = new Set(live.map((t) => String(t.id)));
      const rows = live.map((t, i) => {
        const rec = bySession.get(String(t.id)) || null;
        return {
          kind: 'live',
          order: i,
          task: t,
          archived: !!rec || archivedIds.has(String(t.id)),
          archivedAt: (rec && rec.createdAt) || null,
        };
      });
      for (const rec of archivedRecs) {
        if (liveIds.has(String(rec.sessionId))) continue;
        rows.push({ kind: 'archived', order: rows.length, task: rec, archived: true, archivedAt: rec.createdAt || null });
      }
      const hidden = removedSet();
      return rows.filter((r) => {
        const t = r.task || {};
        return !hidden.has(String(t.sessionId || t.id || ''));
      });
    }

    function applyDesktopFilters(rows) {
      const q = filters.query.trim().toLowerCase();
      return rows.filter((r) => {
        const t = r.task || {};
        if (q) {
          const hit = String(t.title || '').toLowerCase().includes(q)
            || String(t.id || '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (filters.status !== 'all') {
          const st = r.kind === 'live' ? (t.running ? 'running' : 'done') : 'done';
          if (st !== filters.status) return false;
        }
        if (filters.archived === 'archived' && !r.archived) return false;
        if (filters.archived === 'active' && r.archived) return false;
        return true;
      });
    }

    function sortDesktopRows(rows) {
      const list = rows.slice();
      const nameOf = (r) => String((r.task && (r.task.title || r.task.id)) || '');
      // 豆包工作侧栏按项目分组而非时间：以服务端注入的完成时间（stoppedAt）为时间轴，
      // 运行中的置顶；没有时间的旧任务沿用侧栏顺序，避免乱跳
      const stampOf = (r) => {
        const t = r.task || {};
        const n = Number(t.stoppedAt) || Date.parse(t.stoppedAt || '') || 0;
        return Number.isFinite(n) ? n : 0;
      };
      const runningOf = (r) => (r.kind === 'live' && r.task && r.task.running ? 1 : 0);
      switch (filters.sort) {
        case 'time-asc':
          list.sort((a, b) => runningOf(b) - runningOf(a) || stampOf(a) - stampOf(b) || a.order - b.order);
          break;
        case 'name-asc': list.sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'zh-Hans-CN')); break;
        case 'name-desc': list.sort((a, b) => nameOf(b).localeCompare(nameOf(a), 'zh-Hans-CN')); break;
        default:
          list.sort((a, b) => runningOf(b) - runningOf(a) || stampOf(b) - stampOf(a) || a.order - b.order);
      }
      return list;
    }

    function render(data) {
      if (!listEl) return;
      const all = (data && Array.isArray(data.tasks)) ? data.tasks : [];
      const cliTasks = all.filter((t) => t.source !== 'desktop');
      const archivedDesktop = all.filter((t) => t.source === 'desktop' && t.sessionId);
      const archivedIds = new Set(archivedDesktop.map((t) => String(t.sessionId)));
      const cliRows = applyFilters(cliTasks);

      const deskAll = desktopRows(data, archivedIds);
      const deskRows = sortDesktopRows(applyDesktopFilters(deskAll));

      const isDesk = activeList === 'desktop';
      const rows = isDesk ? deskRows : cliRows;
      const total = isDesk ? deskAll.length : cliTasks.length;
      totals[activeList] = rows.length;
      const filtered = filters.query || filters.status !== 'all' || filters.archived !== 'all';

      listEl.innerHTML = '';
      listEl.appendChild(ui.section(isDesk ? '豆包工作桌面端' : '小忆发起的任务', filtered
        ? `筛选 ${rows.length} / 共 ${total} 条`
        : (total ? `共 ${total} 条` : '')));

      if (!rows.length) {
        listEl.appendChild(ui.empty(filtered
          ? '没有符合筛选条件的任务。'
          : (isDesk
            ? '桌面端没有可读取的会话。打开豆包工作后会自动出现。'
            : '还没有任务。到「对话」里选「豆包工作」描述任务即可。')));
        return;
      }

      const visible = rows.slice(0, Math.min(limits[activeList], rows.length));
      if (isDesk) {
        for (const r of visible) listEl.appendChild(renderDesktop(r));
      } else {
        for (const t of visible) listEl.appendChild(renderTask(t));
      }

      if (rows.length > visible.length) {
        const more = el('div', 'db-more', `已显示 ${visible.length} / ${rows.length} 条 · 下拉加载更多`);
        more.addEventListener('click', loadMore);
        listEl.appendChild(more);
      } else if (rows.length > PAGE_SIZE) {
        listEl.appendChild(el('div', 'db-more', `已全部显示（${rows.length} 条）`));
      }
    }

    function loadMore() {
      if (!lastData) return;
      if (limits[activeList] >= totals[activeList]) return;
      limits[activeList] += PAGE_SIZE;
      render(lastData);
    }

    function syncTabs() {
      if (!tabsEl) return;
      tabsEl.querySelectorAll('.db-tab').forEach((btn) => {
        const on = btn.dataset.list === activeList;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }

    function bind(els) {
      listEl = els && els.list;
      tabsEl = els && els.tabs;
      const on = (node, evt, fn) => { if (node) node.addEventListener(evt, fn); };
      const resetLimit = () => { limits[activeList] = PAGE_SIZE; };
      on(els && els.query, 'input', (e) => { filters.query = e.target.value || ''; resetLimit(); render(lastData); });
      on(els && els.status, 'change', (e) => { filters.status = e.target.value; resetLimit(); render(lastData); });
      on(els && els.archived, 'change', (e) => { filters.archived = e.target.value; resetLimit(); render(lastData); });
      on(els && els.sort, 'change', (e) => { filters.sort = e.target.value; render(lastData); });
      on(listEl, 'scroll', () => {
        if (listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 60) loadMore();
      });
      if (tabsEl) {
        syncTabs();
        tabsEl.addEventListener('click', (e) => {
          const btn = e.target.closest('.db-tab');
          if (!btn || btn.dataset.list === activeList) return;
          activeList = btn.dataset.list;
          syncTabs();
          if (listEl) listEl.scrollTop = 0;
          if (lastData) render(lastData);
        });
      }
    }

    let lastData = null;

    function invalidate() {
      detailCache.clear();
    }

    function renderData(data) {
      lastData = data;
      render(data);
    }

    return { bind, render: renderData, invalidate };
  }

  window.PanelDoubaoTasks = { create };
})();
