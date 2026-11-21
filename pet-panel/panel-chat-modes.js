'use strict';

/**
 * 对话类型：快速问答 / 深度执行 / 豆包工作
 *
 * 负责模式定义、切换菜单、默认模式持久化（pet.chat.defaultMode）。
 */

window.PanelChatModes = (function () {
  const { el, icon } = window.PanelChatDom;
  const DEFAULT_MODE = 'quick';

  const MODES = [
    {
      id: 'quick',
      label: '快速问答',
      tone: 'quick',
      icon: 'chat',
      desc: '直连模型，翻译 / 术语 / 润色',
      placeholder: '翻译、术语、润色，直接问…（Enter 发送，Shift+Enter 换行）',
      welcome: '随口问，快速答：翻译、术语、话术润色直接问模型。对话只留在这台 Mac 上。',
      recent: false,
      suggestions: [
        { icon: 'chat', tone: 'v', title: '翻译一句', desc: '中英互译，保留语气', prompt: '把这句翻译成英文：' },
        { icon: 'doc', tone: 'g', title: '解释术语', desc: '一句话讲清概念', prompt: '解释一下这个术语：' },
        { icon: 'chat', tone: 'a', title: '优化话术', desc: '让表达更自然得体', prompt: '帮我优化这段表达：' },
        { icon: 'doc', tone: 'b', title: '总结要点', desc: '长文提炼三条结论', prompt: '帮我总结这段内容的要点：' },
      ],
    },
    {
      id: 'deep',
      label: '深度执行',
      tone: 'deep',
      icon: 'bolt',
      desc: 'DSH 检索文件、写文档、跑任务',
      placeholder: '描述任务，交给 DSH 执行…（Enter 发送，Shift+Enter 换行）',
      welcome: '交给 DSH 长程执行：检索文件、写文档、跑任务。下面是最近 6 个执行任务，点一条可继续对话。',
      recent: true,
      suggestions: [
        { icon: 'search', tone: 'b', title: '检索文件', desc: '全机找文件', prompt: '帮我检索一份文件，关键词是：' },
        { icon: 'doc', tone: 'g', title: '写文档', desc: '从想法到成稿', prompt: '帮我写一份文档，主题是：' },
        { icon: 'bolt', tone: 'v', title: '跑任务', desc: '多步骤自动执行', prompt: '帮我完成这个任务：' },
        { icon: 'sheet', tone: 'a', title: '整理表格', desc: '汇总数据成表', prompt: '把这些内容整理成表格：' },
      ],
    },
    {
      id: 'doubao',
      label: '豆包工作',
      tone: 'doubao',
      icon: 'doc',
      desc: '交给豆包产出文档 / PPT / 表格',
      placeholder: '描述交给豆包的任务，例如：把纪要整理成周报并生成 PPT',
      welcome: '交给豆包工作：写文档、做 PPT、整理文件，产物自动归档。下面是最近 6 个执行任务。',
      recent: true,
      suggestions: [
        { icon: 'doc', tone: 'v', title: '做周报', desc: '纪要整理成周报', prompt: '把这份纪要整理成周报：' },
        { icon: 'slide', tone: 'a', title: '生成 PPT', desc: '主题直接出稿', prompt: '帮我做一份 PPT，主题是：' },
        { icon: 'folder', tone: 'g', title: '整理文件', desc: '归类重命名', prompt: '帮我整理这些文件：' },
        { icon: 'doc', tone: 'b', title: '归档文档', desc: '收进文档库', prompt: '把这批文档归档到文档库：' },
      ],
    },
  ];

  function create(opts) {
    const options = opts || {};
    const api = options.api;
    const btn = options.modeBtn;
    const menu = options.menu;
    const onChange = options.onChange || function () {};

    let current = MODES[0];
    let defaultId = DEFAULT_MODE;
    let defaultBtn = null;

    function byId(id) {
      return MODES.find((m) => m.id === id) || MODES[0];
    }

    function buildMenu() {
      if (!menu) return;
      menu.innerHTML = '';
      menu.appendChild(el('div', 'mm-head', '选择对话类型'));
      MODES.forEach((m) => {
        const item = el('button', 'mm-item');
        item.type = 'button';
        item.dataset.mode = m.id;
        const ico = el('span', `mm-ico ${m.tone}`);
        ico.appendChild(icon(m.icon));
        item.appendChild(ico);
        const txt = el('span', 'mm-txt');
        const name = el('span', 'mm-name', m.label);
        name.appendChild(el('i', 'mm-def', '默认'));
        txt.appendChild(name);
        txt.appendChild(el('span', 'mm-desc', m.desc));
        item.appendChild(txt);
        item.appendChild(el('span', 'mm-check', '✓'));
        item.addEventListener('click', () => {
          setMode(m.id);
          toggle(false);
        });
        menu.appendChild(item);
      });
      defaultBtn = el('button', 'mm-default', '设为默认模式');
      defaultBtn.type = 'button';
      defaultBtn.addEventListener('click', () => saveDefault(current.id));
      menu.appendChild(defaultBtn);
    }

    function paintMenu() {
      if (!menu) return;
      menu.querySelectorAll('.mm-item').forEach((item) => {
        const id = item.dataset.mode;
        item.classList.toggle('active', id === current.id);
        const tag = item.querySelector('.mm-def');
        if (tag) tag.hidden = id !== defaultId;
      });
      if (defaultBtn) {
        const isDefault = current.id === defaultId;
        defaultBtn.textContent = isDefault ? '已设为默认模式' : '设为默认模式';
        defaultBtn.disabled = isDefault;
      }
    }

    function apply(id, notify) {
      current = byId(id);
      if (btn) {
        btn.textContent = current.label;
        btn.classList.remove('quick', 'deep', 'doubao');
        btn.classList.add(current.tone);
        btn.dataset.mode = current.id;
        btn.title = `${current.label}：${current.desc}；点击切换对话类型`;
      }
      paintMenu();
      if (notify !== false) onChange(current);
    }

    function setMode(id) {
      apply(id, true);
    }

    async function saveDefault(id) {
      defaultId = byId(id).id;
      paintMenu();
      try {
        if (api && api.setOption) await api.setOption('pet.chat.defaultMode', defaultId);
      } catch (_) {}
    }

    function toggle(show) {
      if (!menu) return;
      menu.hidden = show === undefined ? !menu.hidden : !show;
    }

    function onDocClick(e) {
      if (!menu || menu.hidden) return;
      if (menu.contains(e.target) || (btn && btn.contains(e.target))) return;
      toggle(false);
    }

    async function init() {
      buildMenu();
      if (btn) btn.addEventListener('click', () => toggle());
      document.addEventListener('click', onDocClick);
      try {
        const cfg = api && api.getPetConfig ? await api.getPetConfig() : null;
        defaultId = byId(cfg && cfg.chatDefaultMode).id;
      } catch (_) {}
      apply(defaultId, true);
    }

    return {
      init,
      setMode,
      current: () => current,
      defaultMode: () => defaultId,
      saveDefault,
    };
  }

  return { create, MODES, DEFAULT_MODE };
})();
