'use strict';

/**
 * 对话内豆包任务：轮询任务详情，实时展示执行过程、Markdown 结果与产物。
 * 仅负责展示，任务本身由主进程 runner 管理与落盘。
 */

window.PanelChatTask = (function () {
  const { el } = window.PanelChatDom;
  const POLL_MS = 900;
  const MAX_MS = 35 * 60 * 1000;
  const MAX_OUT = 20000;
  const MAX_ERR = 4000;

  function create(opts) {
    const api = (opts && opts.api) || null;
    const onHint = (opts && opts.onHint) || function () {};
    const timers = new Map();

    function stop(taskId) {
      const timer = timers.get(taskId);
      if (timer) clearTimeout(timer);
      timers.delete(taskId);
    }

    function stopAll() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    }

    function fmtElapsed(ms) {
      const s = Math.max(0, Math.round((ms || 0) / 1000));
      if (s < 60) return `${s}s`;
      const m = Math.floor(s / 60);
      return `${m}m${String(s % 60).padStart(2, '0')}s`;
    }

    function fmtCount(n) {
      if (n < 1000) return String(n);
      return `${(n / 1000).toFixed(1)}k`;
    }

    function clip(text, max) {
      const s = String(text || '').trim();
      if (!s) return '';
      return s.length > max ? `${s.slice(0, max)}…` : s;
    }

    function statusLabel(task, elapsed, chars) {
      const status = String((task && task.status) || 'starting');
      if (status === 'waiting_approval') return '等待授权';
      if (status === 'running') {
        return chars ? `豆包正在输出… · ${elapsed}` : `豆包正在执行… · ${elapsed}`;
      }
      if (status === 'done') return `执行完成 · ${elapsed}`;
      if (status === 'failed') return `执行失败 · ${elapsed}`;
      if (status === 'canceled') return '已取消';
      return '正在启动…';
    }

    function isTerminal(task) {
      const s = String((task && task.status) || '');
      return s === 'done' || s === 'failed' || s === 'canceled';
    }

    function build(box, task) {
      const ui = {};
      ui.shown = 0;

      ui.head = el('div', 'tl-head');
      ui.dot = el('span', 'tl-dot');
      ui.status = el('span', 'tl-status');
      ui.head.append(ui.dot, ui.status);
      box.appendChild(ui.head);

      ui.proc = el('div', 'tl-proc');
      ui.procDot = el('span', 'tl-proc-dot');
      ui.procText = el('span', 'tl-proc-text');
      ui.proc.append(ui.procDot, ui.procText);
      box.appendChild(ui.proc);

      ui.details = el('details', 'tl-details');
      ui.details.open = true;
      ui.details.appendChild(el('summary', '', '执行过程'));
      ui.steps = el('div', 'tl-steps');
      ui.meta = el('div', 'tl-meta-body');
      ui.details.append(ui.steps, ui.meta);
      box.appendChild(ui.details);

      ui.result = el('section', 'tl-result');
      const head = el('div', 'tl-result-head');
      head.appendChild(el('b', '', '结果'));
      ui.count = el('span', 'tl-result-count');
      ui.copy = el('button', 'tl-copy', '复制');
      ui.copy.type = 'button';
      ui.copy.addEventListener('click', () => {
        if (api && api.copyText && ui.__text) api.copyText(ui.__text);
        ui.copy.textContent = '已复制';
        setTimeout(() => { ui.copy.textContent = '复制'; }, 1500);
      });
      head.append(ui.count, ui.copy);
      ui.md = el('div', 'body tl-md');
      ui.result.append(head, ui.md);
      box.appendChild(ui.result);

      ui.error = el('div', 'tl-error');
      ui.error.hidden = true;
      box.appendChild(ui.error);

      ui.files = el('div', 'tl-files');
      ui.files.hidden = true;
      box.appendChild(ui.files);

      ui.foot = el('div', 'tl-foot');
      ui.footId = el('span', 'tl-id');
      ui.open = el('button', 'tl-open', '打开工作区');
      ui.open.type = 'button';
      ui.open.addEventListener('click', () => {
        if (task.id && api && api.doubaoOpen) {
          api.doubaoOpen({ taskId: task.id, action: 'workspace' });
        }
      });
      ui.foot.append(ui.footId, ui.open);
      box.appendChild(ui.foot);

      return ui;
    }

    function renderSteps(steps, status, chars, artifactCount) {
      const rows = [
        { label: '任务已提交', state: 'done' },
        { label: '豆包开始执行', state: status === 'starting' ? 'active' : 'done' },
      ];
      if (status === 'waiting_approval') {
        rows.push({ label: '等待用户授权', state: 'active' });
      } else {
        const outState = status === 'running'
          ? 'active'
          : (status === 'failed' || status === 'canceled' ? 'fail' : 'done');
        rows.push({
          label: chars ? `生成结果（${fmtCount(chars)} 字）` : '生成结果',
          state: outState,
        });
      }
      if (status === 'done') {
        rows.push({ label: `产物归档（${artifactCount} 个）`, state: 'done' });
      }
      const sig = rows.map((r) => `${r.label}:${r.state}`).join('|');
      if (steps.__sig === sig) return;
      steps.__sig = sig;
      steps.innerHTML = '';
      rows.forEach((r) => {
        const row = el('div', `tl-step s-${r.state}`);
        row.appendChild(el('span', 'tl-step-dot'));
        row.appendChild(el('span', 'tl-step-label', r.label));
        steps.appendChild(row);
      });
    }

    function renderArtifacts(ui, items, task) {
      if (!items.length) {
        ui.files.hidden = true;
        return;
      }
      const sig = items.map((a) => a.rel || a.url || '').join('|');
      ui.files.hidden = false;
      if (ui.files.__sig === sig) return;
      ui.files.__sig = sig;
      ui.files.innerHTML = '';
      ui.files.appendChild(el('div', 'tl-files-title', `产物 · ${items.length}`));
      items.slice(0, 20).forEach((a) => {
        const row = el('div', 'tl-file');
        const name = String(a.name || a.rel || '文件').split('/').pop();
        row.appendChild(el('span', 'tl-file-name', name));
        const btn = el('button', 'tl-open', a.external && a.url ? '打开链接' : '打开');
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (a.external && a.url && api.doubaoOpenLink) api.doubaoOpenLink({ url: a.url });
          else if (api && api.doubaoOpen) {
            api.doubaoOpen({ taskId: task.id, action: 'artifact', rel: a.rel });
          }
        });
        row.appendChild(btn);
        ui.files.appendChild(row);
      });
    }

    function paintMd(ui, partial) {
      let html = partial;
      if (window.PanelMarkdown) html = window.PanelMarkdown.render(partial);
      if (ui.md.__html !== html) {
        ui.md.innerHTML = html;
        ui.md.__html = html;
      }
    }

    /** CLI 非交互模式一次性吐出全文：用渐进渲染模拟流式观感 */
    function startReveal(ui, text) {
      if (ui.revealTimer || ui.shown >= text.length) return;
      const startedAt = Date.now();
      const duration = Math.min(3000, Math.max(400, Math.round(text.length * 1.1)));
      ui.md.classList.add('streaming');
      paintMd(ui, text.slice(0, ui.shown));
      ui.revealTimer = setInterval(() => {
        if (!ui.md.isConnected) {
          clearInterval(ui.revealTimer);
          ui.revealTimer = null;
          return;
        }
        const ratio = Math.min(1, (Date.now() - startedAt) / duration);
        const target = Math.max(ui.shown, Math.floor(text.length * ratio));
        if (target > ui.shown) {
          ui.shown = target;
          paintMd(ui, text.slice(0, target));
        }
        if (ratio >= 1) {
          ui.shown = text.length;
          paintMd(ui, text);
          clearInterval(ui.revealTimer);
          ui.revealTimer = null;
          ui.md.classList.remove('streaming');
        }
      }, 55);
    }

    function paint(ui, detail, startedMs) {
      const task = (detail && detail.task) || {};
      const status = String(task.status || 'starting');
      const endMs = Date.parse(task.finishedAt || '') || Date.now();
      const elapsed = fmtElapsed(endMs - (startedMs || Date.now()));
      const raw = String((detail && detail.output) || '');
      const text = raw.length > MAX_OUT ? `${raw.slice(0, MAX_OUT)}\n\n…（已截断）` : raw;
      const chars = text.trim().length;

      ui.dot.className = `tl-dot s-${status}`;
      ui.status.textContent = statusLabel(task, elapsed, chars);
      ui.status.className = `tl-status s-${status}`;

      const running = status === 'running' || status === 'starting' || status === 'waiting_approval';
      ui.proc.hidden = !running;
      if (running) {
        let line = '任务已提交，等待豆包启动…';
        if (status === 'waiting_approval') line = task.approvalQuestion || '豆包在等待授权';
        else if (status === 'running') {
          line = chars
            ? `已输出 ${fmtCount(chars)} 字，仍在生成…`
            : '豆包正在理解任务并准备执行…';
        }
        ui.procText.textContent = line;
      }

      const meta = [
        `任务 ID：${task.id || '-'}`,
        `状态：${status}`,
        task.startedAt ? `开始：${new Date(task.startedAt).toLocaleString()}` : '',
        task.durationMs != null ? `用时：${fmtElapsed(task.durationMs)}` : '',
        `工作区：${detail.workspace || task.cwd || task.workspaceDir || '-'}`,
      ].filter(Boolean);
      const atts = Array.isArray(task.attachments) ? task.attachments : [];
      if (atts.length) meta.push(`附件：${atts.map((a) => a.name).join('、')}`);
      const metaText = meta.join('\n');
      if (ui.meta.textContent !== metaText) ui.meta.textContent = metaText;

      ui.result.hidden = !chars;
      if (chars) {
        ui.__text = text;
        ui.count.textContent = `${fmtCount(chars)} 字 · Markdown`;
        if (running) {
          ui.shown = text.length;
          paintMd(ui, text);
          ui.md.classList.add('streaming');
        } else {
          startReveal(ui, text);
        }
      }

      const stderr = status === 'failed'
        ? clip((detail && detail.stderr) || task.error || '', MAX_ERR)
        : '';
      ui.error.hidden = !stderr;
      if (stderr && ui.error.textContent !== stderr) ui.error.textContent = stderr;

      const items = Array.isArray(detail && detail.artifacts) ? detail.artifacts : [];
      renderSteps(ui.steps, status, chars, items.length);
      renderArtifacts(ui, items, task);

      ui.footId.textContent = task.id ? `任务 ${task.id}` : '';
      ui.open.hidden = !task.id;

      if (isTerminal(task) && !ui.__settled) {
        ui.__settled = true;
        ui.details.open = false;
      }
    }

    /**
     * @param {object} p
     * @param {object} p.task 提交后返回的任务记录（含 id）
     * @param {HTMLElement} p.bubble 助手气泡
     * @param {(task:object, detail:object)=>void} [p.onSettled]
     */
    function watch(p) {
      const taskId = p && p.task && p.task.id;
      const bubble = p && p.bubble;
      if (!taskId || !bubble) return { stop: function () {} };

      stop(taskId);
      const box = el('div', 'task-live');
      bubble.appendChild(box);
      const ui = build(box, p.task || {});

      const startedMs = Date.parse((p.task && p.task.startedAt) || '') || Date.now();
      const deadline = Date.now() + MAX_MS;
      let failures = 0;
      let settled = false;

      const tick = async () => {
        if (!bubble.isConnected) { stop(taskId); return; }
        if (Date.now() > deadline) {
          ui.error.hidden = false;
          ui.error.textContent = '任务状态读取超时，请到「豆包任务列表」查看';
          stop(taskId);
          return;
        }
        let detail = null;
        try {
          detail = await api.doubaoDetail({ taskId });
        } catch (_) {
          failures += 1;
          if (failures >= 8) {
            ui.error.hidden = false;
            ui.error.textContent = '无法读取任务状态';
            stop(taskId);
            return;
          }
        }
        if (detail && detail.ok) {
          failures = 0;
          paint(ui, detail, startedMs);
          if (isTerminal(detail.task)) {
            settled = true;
            stop(taskId);
            if (!bubble.isConnected) return;
            if (detail.task.status === 'failed') {
              onHint(`豆包任务失败：${clip(detail.stderr || detail.task.error || '未知错误', 80)}`);
            } else if (detail.task.status === 'done') {
              onHint('豆包任务已完成');
            }
            if (typeof p.onSettled === 'function') {
              try { p.onSettled(detail.task, detail); } catch (_) {}
            }
            return;
          }
        }
        if (!settled) timers.set(taskId, setTimeout(tick, POLL_MS));
      };

      timers.set(taskId, setTimeout(tick, 300));
      return { stop: () => stop(taskId) };
    }

    return { watch, stop, stopAll };
  }

  return { create };
})();
