// ============================================================
// doclibPanelsUtil.js — 文档库 2.0 面板共用工具（渲染层）
//
// 统一：IPC 返回解包、HTML 转义、大小/时间格式化、Toast、内嵌视图、面板文案（中/英）。
// 只提供无状态工具，不承载业务逻辑。
// ============================================================
(function () {
  'use strict';

  const TEXT = {
    zh: {
      ok: '确定', cancel: '取消', close: '关闭', refresh: '刷新', open: '打开', reveal: '定位',
      commonSave: '保存',
      loading: '加载中…', error: '操作失败', empty: '暂无数据', done: '已完成',
      searchPlaceholder: '搜索文件 / 正文 / 拼音首字母（⌘K）',
      searchTab: '检索', searchHint: '输入关键词开始检索（支持拼音首字母与正文）',
      searchAll: '全部', searchTypeAll: '全部类型', searchSourceAll: '全部来源',
      searchSourceManaged: '受管索引', searchSourceLocal: '未纳管', searchStatusAll: '全部状态',
      searchStatusDup: '重复', searchStatusVersion: '版本族', searchStatusMissing: '已丢失',
      searchEmpty: '没有找到匹配的文件', searchExpand: '扩大到全盘搜索', searchNotFoundLocal: '全盘索引也未命中',
      searchIndexed: '已索引 {n} 个文件', searchLocalTag: '未纳管', searchDupTag: '多次出现',
      searchVersionTag: '版本族', searchMissingTag: '丢失', searchTextIndexed: '正文 {n}',
      dupTab: '重复清理',
      dupTitle: '重复文件清理', dupSubtitle: '仅处理内容完全一致（同 hash）的文件；默认只标记，不做任何删除。',
      dupScan: '扫描重复', dupMode: '执行方式', dupModeFlag: '仅标记（默认）', dupModeLink: '软链替换',
      dupModeTrash: '移入回收区',
      dupModeHintFlag: '只在结果里标注重复，不改动磁盘文件。',
      dupModeHintLink: '删除冗余副本，并在原位置创建指向保留文件的软链接。',
      dupModeHintTrash: '冗余副本移入回收区（保留 30 天），原位补软链接，可随时恢复。',
      dupSelectAll: '全选', dupExecute: '执行清理', dupWasted: '可释放 {s}',
      dupKeep: '保留', dupManaged: '受管', dupPrimary: '主路径',
      dupConfirmLink: '将删除 {n} 个冗余副本并替换为软链接，确认执行？',
      dupConfirmTrash: '将把 {n} 个冗余副本移入回收区，确认执行？',
      dupDone: '已保留 {kept} 组，处理 {n} 个副本，释放 {s}',
      dupUndo: '撤销本批次', dupUndoDone: '已撤销并恢复 {n} 个文件',
      dupNoGroups: '没有发现完全重复的文件', dupGroupCount: '{n} 组重复',
      dupNearTitle: '近似重复（仅提示，不自动处理）', dupNearHint: '同名但内容不同，可能是不同版本。',
      dupTrashTitle: '回收区', dupTrashEmpty: '回收区为空', dupRestore: '恢复', dupPurge: '彻底删除',
      dupPurgeConfirm: '彻底删除后不可恢复，确认？', dupAgeDays: '{n} 天前',
      dupSelected: '已选 {n} 组', dupBroken: '{n} 个处理失败',
      verTab: '版本族',
      verTitle: '版本族', verSubtitle: '把 v1 / v2 / (1) / 副本 / 定稿 等近似同名文件归为同一族。',
      verEmpty: '没有发现版本族（至少需要两个近似同名文件）', verLatest: '最新',
      verPinned: '已标记', verSetPinned: '标为最新', verPinnedDone: '已标记为最新版本',
      verCount: '{n} 个版本', verNoPin: '按版本号 / 修改时间排序',
      wizTab: '整理向导',
      wizTitle: '文档整理向导', wizTabRoots: '受管目录', wizTabDesktop: '桌面清理', wizTabRules: '归类规则',
      rootsHint: '「可整理」目录允许归类移动/软链；「仅索引」目录只参与搜索，不会被移动。',
      rootsAdd: '添加目录', rootsScan: '立即扫描', rootsScanning: '扫描中…',
      rootsRemove: '移除', rootsRemoveConfirm: '移除后该目录的文件不再被索引（不删除磁盘文件），确认？',
      rootsEmpty: '还没有受管目录', rootsModeManage: '可整理', rootsModeIndex: '仅索引',
      rootsDocs: '{n} 个文件', rootsMissing: '目录不存在', rootsScanDone: '扫描完成：新增/更新 {n} 个文件',
      deskTitle: '桌面清理', deskSource: '待整理目录', deskChoose: '选择目录', deskScan: '扫描并预览',
      deskModeLink: '软链归档（原位保留）', deskModeMove: '移动归档',
      deskModeLinkHint: '在库内建立分类软链，桌面原文件保留不动。',
      deskModeMoveHint: '把文件移动到目标库分类目录，原位置不再保留。',
      deskApply: '执行整理', deskApplyConfirm: '将移动 {n} 个文件到目标库，确认执行？',
      deskDone: '整理完成：移动 {moved} 个，建立链接 {links} 个，跳过 {skipped} 个',
      deskGuard: '已跳过 {n} 个代码/不确定文件', deskRulesMatched: '{n} 条规则命中',
      deskTarget: '建议去向', deskTotal: '共 {n} 个文件', deskSelected: '已选 {n} 个',
      deskNoPreview: '选择目录后点击「扫描并预览」', deskEmpty: '该目录没有可整理的文件',
      deskFolder: '目标目录', deskPickAll: '全选本组',
      rulesTitle: '归类规则', rulesHint: '规则优先于内置关键词分类；目标填写目标库内的相对目录，如「客户A/需求」。',
      rulesEmpty: '还没有自定义规则', rulesName: '规则名（可选）', rulesKeywords: '名称关键词（逗号分隔）',
      rulesExts: '扩展名（逗号分隔）', rulesTarget: '目标目录', rulesPriority: '优先级',
      rulesAdd: '添加规则', rulesDelete: '删除', rulesSaved: '规则已保存',
      rulesRequired: '请至少填写关键词、扩展名或目录前缀之一，并填写目标目录',
      rulesDirPrefix: '源目录前缀（可选）',
      libRequired: '请先在「归档引擎」设置目标库目录，再执行整理',
      deskNothingSelected: '请先勾选要整理的文件',
      unitItems: '个文件', unitGroups: '组', unitVersions: '个版本',
    },
    en: {
      ok: 'OK', cancel: 'Cancel', close: 'Close', refresh: 'Refresh', open: 'Open', reveal: 'Reveal',
      commonSave: 'Save',
      loading: 'Loading…', error: 'Failed', empty: 'No data', done: 'Done',
      searchPlaceholder: 'Search name / content / pinyin initials (⌘K)',
      searchTab: 'Search', searchHint: 'Type keywords to start searching (pinyin initials and content supported)',
      searchAll: 'All', searchTypeAll: 'All types', searchSourceAll: 'All sources',
      searchSourceManaged: 'Managed index', searchSourceLocal: 'Unmanaged', searchStatusAll: 'All statuses',
      searchStatusDup: 'Duplicates', searchStatusVersion: 'Version family', searchStatusMissing: 'Missing',
      searchEmpty: 'No matching files', searchExpand: 'Search entire disk', searchNotFoundLocal: 'Nothing in the local index either',
      searchIndexed: '{n} files indexed', searchLocalTag: 'Unmanaged', searchDupTag: 'Multiple copies',
      searchVersionTag: 'Version family', searchMissingTag: 'Missing', searchTextIndexed: 'text {n}',
      dupTab: 'Duplicates',
      dupTitle: 'Duplicate cleanup', dupSubtitle: 'Only exact duplicates (same hash). Default mode only flags them.',
      dupScan: 'Scan duplicates', dupMode: 'Mode', dupModeFlag: 'Flag only (default)', dupModeLink: 'Replace with links',
      dupModeTrash: 'Move to trash',
      dupModeHintFlag: 'Only marks duplicates in results; no disk changes.',
      dupModeHintLink: 'Delete redundant copies and create symlinks to the kept file.',
      dupModeHintTrash: 'Move redundant copies to trash (kept 30 days), leave symlinks, restorable.',
      dupSelectAll: 'Select all', dupExecute: 'Run cleanup', dupWasted: '{s} reclaimable',
      dupKeep: 'Keep', dupManaged: 'Managed', dupPrimary: 'Primary',
      dupConfirmLink: 'Delete {n} redundant copies and replace with symlinks?',
      dupConfirmTrash: 'Move {n} redundant copies to trash?',
      dupDone: 'Kept {kept} groups, processed {n} copies, freed {s}',
      dupUndo: 'Undo batch', dupUndoDone: 'Restored {n} files',
      dupNoGroups: 'No exact duplicates found', dupGroupCount: '{n} duplicate groups',
      dupNearTitle: 'Near duplicates (info only)', dupNearHint: 'Same name, different content — likely versions.',
      dupTrashTitle: 'Trash', dupTrashEmpty: 'Trash is empty', dupRestore: 'Restore', dupPurge: 'Delete permanently',
      dupPurgeConfirm: 'Permanent deletion cannot be undone. Continue?', dupAgeDays: '{n} days ago',
      dupSelected: '{n} groups selected', dupBroken: '{n} failed',
      verTab: 'Versions',
      verTitle: 'Version families', verSubtitle: 'Groups v1 / v2 / (1) / copy / final files with similar names.',
      verEmpty: 'No version families found', verLatest: 'Latest',
      verPinned: 'Pinned', verSetPinned: 'Mark latest', verPinnedDone: 'Marked as latest',
      verCount: '{n} versions', verNoPin: 'Sorted by version / modified time',
      wizTab: 'Organize',
      wizTitle: 'Organize wizard', wizTabRoots: 'Managed folders', wizTabDesktop: 'Desktop cleanup', wizTabRules: 'Rules',
      rootsHint: 'Manage folders can be organized (move/link); Index-only folders are searchable but never moved.',
      rootsAdd: 'Add folder', rootsScan: 'Scan now', rootsScanning: 'Scanning…',
      rootsRemove: 'Remove', rootsRemoveConfirm: 'Remove this folder from the index? Files on disk are not deleted.',
      rootsEmpty: 'No managed folders yet', rootsModeManage: 'Manage', rootsModeIndex: 'Index only',
      rootsDocs: '{n} files', rootsMissing: 'Folder missing', rootsScanDone: 'Scan done: {n} files added/updated',
      deskTitle: 'Desktop cleanup', deskSource: 'Source folder', deskChoose: 'Choose folder', deskScan: 'Scan & preview',
      deskModeLink: 'Link archive (keep original)', deskModeMove: 'Move archive',
      deskModeLinkHint: 'Create classified links in the library; originals stay where they are.',
      deskModeMoveHint: 'Move files into the library; originals are removed.',
      deskApply: 'Apply', deskApplyConfirm: 'Move {n} files into the library?',
      deskDone: 'Done: {moved} moved, {links} links created, {skipped} skipped',
      deskGuard: '{n} code/uncertain files skipped', deskRulesMatched: '{n} rules matched',
      deskTarget: 'Suggested target', deskTotal: '{n} files', deskSelected: '{n} selected',
      deskNoPreview: 'Choose a folder and click Scan & preview', deskEmpty: 'Nothing to organize here',
      deskFolder: 'Target folder', deskPickAll: 'Select group',
      rulesTitle: 'Organize rules', rulesHint: 'Rules override built-in keyword classification. Target is a relative folder in the library, e.g. "CustomerA/Requirement".',
      rulesEmpty: 'No custom rules', rulesName: 'Rule name (optional)', rulesKeywords: 'Name keywords (comma separated)',
      rulesExts: 'Extensions (comma separated)', rulesTarget: 'Target folder', rulesPriority: 'Priority',
      rulesAdd: 'Add rule', rulesDelete: 'Delete', rulesSaved: 'Rules saved',
      rulesRequired: 'Fill at least one matcher and a target folder',
      rulesDirPrefix: 'Source dir prefix (optional)',
      libRequired: 'Set a library folder in the Archive tab before organizing',
      deskNothingSelected: 'Select at least one file first',
      unitItems: 'files', unitGroups: 'groups', unitVersions: 'versions',
    },
  };

  function t(key, vars) {
    const lang = (window.i18n && window.i18n.locale === 'en') ? 'en' : 'zh';
    let s = (TEXT[lang] && TEXT[lang][key]) || TEXT.zh[key] || key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.split('{' + k + '}').join(String(v));
    return s;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function call(promise) {
    const r = await promise;
    if (!r || r.ok === false) {
      const e = new Error(r ? r.error : 'ERROR');
      e.code = r ? r.error : 'ERROR';
      throw e;
    }
    return r.data;
  }

  function api() { return window.electronAPI && window.electronAPI.doclib; }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function fmtTime(s) {
    const v = String(s || '').replace('T', ' ');
    return v.slice(0, 16);
  }

  function toast(msg, type = 'info') {
    if (window.App && typeof window.App.showToast === 'function') window.App.showToast(msg, type);
  }

  /* ---------------- 内嵌视图（与原生 Tab 同一显示区） ---------------- */

  const VIEWS = {};

  /**
   * 注册/获取一个文档库内嵌视图：自动追加 Tab 与 pane（复用 .dlw-tab/.dlw-pane）。
   * 与 doclibView 的 _switchTab 兼容：未知 data-tab 会被其忽略，由本模块切换。
   */
  function view(id, label, onShow) {
    let v = VIEWS[id];
    const panel = document.getElementById('doclibPanel');
    const tabs = panel && panel.querySelector('.dlw-tabs');
    if (!tabs) return v || null;
    if (!v) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dlw-tab dlp-view-tab';
      btn.dataset.tab = id;
      btn.textContent = label || id;
      tabs.appendChild(btn);
      const pane = document.createElement('section');
      pane.className = 'dlw-pane dlp-view-pane hidden';
      pane.dataset.pane = id;
      pane.innerHTML = '<div class="dlp-view-card"><div class="dlp-view-body"></div></div>';
      panel.appendChild(pane);
      v = VIEWS[id] = { id, btn, pane, body: pane.querySelector('.dlp-view-body'), onShow: null };
      btn.addEventListener('click', () => activateView(id));
    }
    if (label) v.btn.textContent = label;
    if (typeof onShow === 'function') v.onShow = onShow;
    return v;
  }

  /** 激活内嵌视图（隐藏原生 pane，高亮自身 Tab），并触发 onShow */
  function activateView(id) {
    const v = VIEWS[id];
    if (!v) return null;
    const panel = v.pane.parentNode;
    panel.querySelectorAll('.dlw-tab').forEach(b => b.classList.toggle('active', b === v.btn));
    panel.querySelectorAll('.dlw-pane').forEach(p => p.classList.toggle('hidden', p !== v.pane));
    try { if (v.onShow) v.onShow(); } catch (e) { console.warn('[Doclib] view show failed:', e.message); }
    return v;
  }

  function debounce(fn, ms) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  /** 等 doclibView 挂载出 .dlw-tabs 后回调（只触发一次） */
  function whenDoclib(fn) {
    let done = false;
    const tryRun = () => {
      if (done) return true;
      const tabs = document.querySelector('#doclibPanel .dlw-tabs');
      if (!tabs) return false;
      done = true;
      try { fn(tabs); } catch (e) { console.warn('[Doclib] panel mount failed:', e.message); }
      return true;
    };
    if (tryRun()) return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => setTimeout(tryRun, 0));
    } else {
      setTimeout(tryRun, 0);
    }
    let n = 0;
    const timer = setInterval(() => {
      if (tryRun() || ++n > 80) clearInterval(timer);
    }, 100);
  }

  /** 在系统文件管理器中定位 */
  async function reveal(p) {
    try {
      if (p && window.electronAPI && window.electronAPI.openInFinder) {
        await window.electronAPI.openInFinder(p);
      }
    } catch (e) {}
  }

  window.DoclibPanels = {
    t, esc, call, api, fmtSize, fmtTime, toast, debounce,
    view, activateView, whenDoclib, reveal, TEXT,
  };
})();
