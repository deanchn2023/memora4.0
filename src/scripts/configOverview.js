'use strict';

/**
 * 关于页 · 标准配置模板 / 配置总览 / 对话配置引导
 *
 * 定位：把「有哪些配置、当前值是什么、怎么改」集中展示在关于页。
 * 约束：
 *  - 只通过 preload 暴露的 config.* 访问主进程配置服务，不直写 settings.json。
 *  - 「一键还原」仅覆盖 STANDARD_KEYS 白名单，绝不含 secret（API Key / Token）。
 *  - 不改造现有设置页；每个配置项提供「打开设置」跳回原面板。
 *  - 对话配置：跳转 DSH 工作台并预填指令，由用户确认后发送，本模块不直接写入。
 */
(function () {
  const GROUP_ORDER = ['models', 'experts', 'personal', 'appearance', 'data'];
  const GROUP_LABELS = {
    models: '模型与智能体',
    experts: '专家与提示词',
    personal: '个人与知识',
    appearance: '外观与交互',
    data: '数据与安全',
  };
  const VISIBLE_ROWS = 6;

  // 标准配置模板：只包含非密钥、可写、默认值有实际意义的配置项
  const STANDARD_KEYS = [
    'llm.dailyLimit',
    'dsh.provider',
    'dsh.model',
    'dsh.searchHarness',
    'dsh.autoUpgrade',
    'dsh.registry',
    'asr.provider',
    'asr.tencent.engineModel',
    'pet.enabled',
    'pet.avatar',
    'pet.name',
    'pet.scale',
    'clipboard.freqEnabled',
    'clipboard.bufferEnabled',
    'clipboard.associationEnabled',
    'clipboard.splitPromptEnabled',
    'clipboard.expertAutoProcess',
    'clipboard.freqActive',
    'clipboard.freqNormal',
    'clipboard.freqIdle',
    'clipboard.freqDisabled',
    'clipboard.activeThreshold',
    'clipboard.idleThreshold',
    'appearance.locale',
  ];

  const TEMPLATE_POINTS = [
    { icon: '🧠', title: '模型与智能体', desc: 'DSH 使用火山方舟 Provider，模型与联网搜索、自动升级保持开启；LLM 每日调用上限 1000 次。' },
    { icon: '🐱', title: '外观与交互', desc: '中文界面、桌宠「豆姐」显示；剪贴板暂存聚合、关联分析、专家自动处理全部开启。' },
    { icon: '🎙️', title: '语音与输入', desc: '语音转写使用火山引擎，引擎模型 16k_zh_en（中英混合），识别中英文夹杂内容。' },
    { icon: '🔐', title: '密钥与安全', desc: 'API Key / Token 不参与还原；同步、保险库等安全设置保持现状，由你按需开启。' },
  ];

  const CHIPS = [
    { icon: '🇨🇳', label: '界面设为中文', prompt: '请把 Memora 的界面语言设置为中文（配置项 appearance.locale 设为 zh）。先预览，等我确认后再写入。' },
    { icon: '🇬🇧', label: 'Set UI to English', prompt: 'Set the Memora UI language to English (config key appearance.locale = en). Show a dry-run preview first, and write only after I confirm.' },
    { icon: '🧠', label: '换用 DeepSeek 官方', prompt: '请把 DSH 的 Provider 换成 deepseek-official。先列出可选值与影响，再用 memora_config_set 做 dryRun 预览，等我确认后写入。' },
    { icon: '🌐', label: '开启联网搜索', prompt: '请打开 DSH 的豆包搜索 Harness（dsh.searchHarness=true），先预览再写入。' },
    { icon: '⬆️', label: '关闭 DSH 自动升级', prompt: '请关闭 DSH 自动升级（dsh.autoUpgrade=false），先预览再写入。' },
    { icon: '📋', label: '开启剪贴板聚合', prompt: '请开启剪贴板暂存聚合（clipboard.bufferEnabled=true），先预览再写入。' },
    { icon: '🐱', label: '隐藏桌宠', prompt: '请把桌面宠物隐藏（pet.enabled=false），先预览再写入。' },
    { icon: '🔍', label: '检查当前配置', prompt: '请读取 Memora 当前的模型与智能体配置，指出不一致或不完整的地方，并给出修复建议。' },
  ];

  const state = {
    bound: false,
    loading: false,
    rendered: false,
    schema: null,
    values: null,
    expanded: new Set(),
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message, type) {
    try {
      if (window.App && typeof window.App.showToast === 'function') {
        window.App.showToast(message, type || 'success');
        return;
      }
    } catch (_) {}
    console.log(`[ConfigOverview] ${message}`);
  }

  function configApi() {
    return window.electronAPI && window.electronAPI.config ? window.electronAPI.config : null;
  }

  function isAboutVisible() {
    const panel = $('aboutPanel');
    return !!panel && !panel.classList.contains('hidden');
  }

  function openSettings(tab) {
    const App = window.App;
    if (!App) return;
    try {
      App.showSettingsModal();
      if (tab) App.switchSettingsTab(tab);
    } catch (e) {
      console.warn('[ConfigOverview] open settings failed:', e);
    }
  }

  function askConfirm(title, message) {
    const App = window.App;
    if (App && typeof App.showConfirmDialog === 'function') {
      return App.showConfirmDialog(title, message);
    }
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }

  async function ensureData(force) {
    const api = configApi();
    if (!api) throw new Error('配置服务不可用，请重启 Memora');
    if (state.values && !force) return;
    const [schema, values] = await Promise.all([api.listSchema(), api.getValues({})]);
    state.schema = schema;
    state.values = values;
  }

  function actionHtml(item) {
    if (item.uiTab) {
      return `<button type="button" class="cfg-link" data-open-tab="${escapeHtml(item.uiTab)}">打开设置</button>`;
    }
    if (item.writable) {
      return `<button type="button" class="cfg-link" data-prompt-key="${escapeHtml(item.key)}">对话配置</button>`;
    }
    return '<span class="cfg-muted">设置中修改</span>';
  }

  function rowHtml(item) {
    const cls = item.sensitivity === 'secret' ? ' cfg-row-secret' : '';
    return `<div class="cfg-row${cls}">
      <div class="cfg-row-main">
        <span class="cfg-row-label">${escapeHtml(item.label)}</span>
        <code class="cfg-row-key">${escapeHtml(item.key)}</code>
      </div>
      <div class="cfg-row-right">
        <span class="cfg-row-value" title="${escapeHtml(item.display)}">${escapeHtml(item.display)}</span>
        ${actionHtml(item)}
      </div>
    </div>`;
  }

  function renderGroups() {
    const host = $('cfgGroups');
    if (!host) return;
    const items = (state.values && state.values.items) || [];
    const buckets = new Map();
    GROUP_ORDER.forEach((id) => buckets.set(id, []));
    for (const item of items) {
      if (!buckets.has(item.group)) buckets.set(item.group, []);
      buckets.get(item.group).push(item);
    }

    const blocks = [];
    for (const [groupId, list] of buckets) {
      if (!list.length) continue;
      const expanded = state.expanded.has(groupId);
      const rows = expanded ? list : list.slice(0, VISIBLE_ROWS);
      const more = list.length > VISIBLE_ROWS
        ? `<button type="button" class="cfg-more" data-expand-group="${escapeHtml(groupId)}">${expanded ? '收起' : `展开全部 ${list.length} 项`}</button>`
        : '';
      const writable = list.filter((i) => i.writable).length;
      blocks.push(`<section class="cfg-group">
        <div class="cfg-group-head">
          <h4>${escapeHtml(GROUP_LABELS[groupId] || groupId)}</h4>
          <span class="cfg-group-meta">${list.length} 项 · ${writable} 项可对话修改</span>
        </div>
        <div class="cfg-rows">${rows.map(rowHtml).join('')}</div>
        ${more}
      </section>`);
    }

    host.innerHTML = blocks.join('') || '<div class="cfg-empty">暂无可展示的配置项</div>';
  }

  function renderTemplatePoints() {
    const host = $('cfgTemplateGrid');
    if (!host) return;
    host.innerHTML = TEMPLATE_POINTS.map((p) => `<div class="cfg-point">
      <span class="cfg-point-ico">${p.icon}</span>
      <div><strong>${escapeHtml(p.title)}</strong><span>${escapeHtml(p.desc)}</span></div>
    </div>`).join('');
  }

  function renderChips() {
    const host = $('cfgChips');
    if (!host) return;
    host.innerHTML = CHIPS.map((c, i) => `<button type="button" class="cfg-chip" data-chip="${i}">
      <span class="cfg-chip-ico">${c.icon}</span>${escapeHtml(c.label)}
    </button>`).join('');
  }

  function renderShell() {
    const host = $('aboutConfigOverview');
    if (!host) return;
    if (state.rendered) return;
    host.innerHTML = `
      <section class="cfg-card">
        <div class="cfg-card-head">
          <div class="cfg-card-title">
            <h3>⚙️ 标准配置模板</h3>
            <p>推荐的开箱配置：模型与智能体、外观交互、语音输入保持最佳组合。下方的「配置总览」仍可打开原来的设置面板逐项调整，也可以直接让 DSH 帮你改。</p>
          </div>
          <button type="button" class="cfg-btn cfg-btn-primary" id="cfgRestoreBtn">一键还原标准配置</button>
        </div>
        <div class="cfg-template-grid" id="cfgTemplateGrid"></div>
        <div class="cfg-note">还原只覆盖 ${STANDARD_KEYS.length} 项非密钥配置，不会读取或修改 API Key / Token。执行前会二次确认。</div>
      </section>

      <section class="cfg-card">
        <div class="cfg-card-head">
          <div class="cfg-card-title">
            <h3>🧭 配置总览</h3>
            <p>按菜单分组展示全部配置项与当前值（密钥仅显示是否已配置）。点击「打开设置」跳转到原来的设置面板。</p>
          </div>
          <div class="cfg-head-actions">
            <button type="button" class="cfg-btn" id="cfgOpenSettingsBtn">打开完整设置</button>
            <button type="button" class="cfg-btn" id="cfgRefreshBtn">刷新</button>
          </div>
        </div>
        <div class="cfg-groups" id="cfgGroups"><div class="cfg-empty">正在读取配置…</div></div>
      </section>

      <section class="cfg-card">
        <div class="cfg-card-head">
          <div class="cfg-card-title">
            <h3>💬 用对话完成配置</h3>
            <p>点击下面的引导，会自动打开 DSH 工作台并把指令填入输入框。确认无误后发送，DSH 会调用 Memora 配置工具修改；写入前会先给出变更预览。</p>
          </div>
        </div>
        <div class="cfg-chips" id="cfgChips"></div>
        <div class="cfg-note">提示：模型、Provider 等配置可能需要重载 DSH 工作台；密钥类配置只写不回显，不会出现在对话记录里。</div>
      </section>`;
    state.rendered = true;
    renderTemplatePoints();
    renderChips();
  }

  function setBusy(busy) {
    const btn = $('cfgRestoreBtn');
    if (!btn) return;
    btn.disabled = !!busy;
    btn.textContent = busy ? '正在还原…' : '一键还原标准配置';
  }

  async function restoreStandard() {
    const api = configApi();
    if (!api) {
      toast('配置服务不可用，请重启 Memora', 'error');
      return;
    }
    const confirmed = await askConfirm(
      '还原标准配置',
      `将把 ${STANDARD_KEYS.length} 项非密钥配置恢复为标准模板（模型、外观、语音、剪贴板等）。\nAPI Key / Token 不会被读取或修改。\n\n是否继续？`
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const res = await api.resetValues({ keys: STANDARD_KEYS, confirm: true });
      const count = (res && res.applied && res.applied.length) || 0;
      const errors = (res && res.errors) || [];
      if (errors.length) {
        toast(`已还原 ${count} 项，${errors.length} 项失败：${errors[0].error || ''}`, 'warning');
      } else {
        toast(`已还原 ${count} 项标准配置`, 'success');
      }
      state.values = null;
      await ensureData(true);
      renderGroups();
    } catch (e) {
      toast(`还原失败：${e.message || e}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  function findItem(key) {
    const items = (state.values && state.values.items) || [];
    return items.find((i) => i.key === key) || null;
  }

  function promptForKey(key) {
    const item = findItem(key);
    if (!item) return '';
    const valueHint = item.sensitivity === 'secret' || !item.display || item.display === '—'
      ? ''
      : `当前值：${item.display}。`;
    return `请帮我修改 Memora 配置项「${item.label}」（key: ${item.key}）。${valueHint}`
      + '先用 memora_config_schema 确认类型与可选值，再用 memora_config_set 做 dryRun 预览，等我确认后再写入。';
  }

  function sendToDsh(prompt) {
    if (!prompt) return;
    if (window.DshBridge && typeof window.DshBridge.openWithPrompt === 'function') {
      window.DshBridge.openWithPrompt(prompt);
      return;
    }
    try {
      if (window.electronAPI && window.electronAPI.writeClipboardText) {
        window.electronAPI.writeClipboardText(prompt);
      }
    } catch (_) {}
    toast('已复制配置指令，请打开 DSH 并粘贴发送', 'warning');
  }

  async function render(force) {
    renderShell();
    if (state.loading) return;
    state.loading = true;
    try {
      await ensureData(force);
      renderGroups();
    } catch (e) {
      const host = $('cfgGroups');
      if (host) host.innerHTML = `<div class="cfg-empty cfg-error">配置读取失败：${escapeHtml(e.message || e)}</div>`;
    } finally {
      state.loading = false;
    }
  }

  function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const tab = target.closest('.settings-tab[data-tab="about"]');
    if (tab) {
      setTimeout(() => render(), 0);
      return;
    }

    if (target.closest('#cfgRestoreBtn')) {
      restoreStandard();
      return;
    }
    if (target.closest('#cfgOpenSettingsBtn')) {
      openSettings('llm');
      return;
    }
    if (target.closest('#cfgRefreshBtn')) {
      render(true);
      return;
    }

    const openTab = target.closest('[data-open-tab]');
    if (openTab) {
      openSettings(openTab.getAttribute('data-open-tab'));
      return;
    }

    const promptBtn = target.closest('[data-prompt-key]');
    if (promptBtn) {
      sendToDsh(promptForKey(promptBtn.getAttribute('data-prompt-key')));
      return;
    }

    const chip = target.closest('[data-chip]');
    if (chip) {
      const idx = Number(chip.getAttribute('data-chip'));
      const entry = CHIPS[idx];
      if (entry) sendToDsh(entry.prompt);
      return;
    }

    const expand = target.closest('[data-expand-group]');
    if (expand) {
      const groupId = expand.getAttribute('data-expand-group');
      if (state.expanded.has(groupId)) state.expanded.delete(groupId);
      else state.expanded.add(groupId);
      renderGroups();
    }
  }

  function bind() {
    if (state.bound) return;
    state.bound = true;
    document.addEventListener('click', onClick);
    try {
      const api = configApi();
      if (api && typeof api.onChanged === 'function') {
        api.onChanged(() => {
          if (state.loading) return;
          if (isAboutVisible()) render(true);
        });
      }
    } catch (_) {}
  }

  function init() {
    bind();
    render();
  }

  window.ConfigOverview = { render, restoreStandard, openSettings, STANDARD_KEYS };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  } else {
    setTimeout(init, 0);
  }
})();
