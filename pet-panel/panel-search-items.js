'use strict';

/**
 * 文件检索结果归一化：把豆包归档、豆包产物与本机文件整理成统一列表项。
 * 只导出纯函数，便于检索页渲染与去重。
 */

window.PanelSearchItems = (function () {
  const TYPE_LABEL = {
    document: '文档', spreadsheet: '表格', presentation: '演示', image: '图片',
    video: '视频', audio: '音频', archive: '压缩包', code: '代码', other: '其他',
  };

  function fmtSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function fmtWhen(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function joinMeta(parts) {
    return parts.filter(Boolean).join(' · ');
  }

  function doubaoKey(it) {
    return `${it.taskId || ''}|${it.rel || ''}`;
  }

  function itemKey(it) {
    return `${it.kind}|${it.taskId || ''}|${it.rel || ''}|${it.path || it.url || ''}`;
  }

  function normalizeDoc(d) {
    const pathText = d.path || d.url || d.rel || '';
    return {
      kind: 'docs',
      name: d.name || d.rel || '未命名文件',
      sub: joinMeta([
        d.taskTitle ? `任务：${d.taskTitle}` : '',
        TYPE_LABEL[d.type] || d.type || '',
        fmtSize(d.size),
        fmtWhen(d.mtime),
        d.missing || d.present === false ? '文件缺失' : '',
        pathText,
      ]),
      path: d.path || '',
      url: d.external ? (d.url || '') : '',
      taskId: d.taskId || '',
      rel: d.rel || '',
      openKind: d.external && d.url ? 'link' : d.origin ? 'artifact' : d.path ? 'workspace' : 'link',
    };
  }

  function normalizeArtifact(a) {
    return {
      kind: 'artifacts',
      name: a.name || a.rel || '未命名产物',
      sub: joinMeta([
        a.taskTitle ? `任务：${a.taskTitle}` : '',
        TYPE_LABEL[a.type] || a.type || '',
        fmtSize(a.size),
        fmtWhen(a.mtime),
        a.archived ? '已归档' : '未归档',
        a.origin || a.rel || '',
      ]),
      path: a.origin || '',
      url: a.external ? (a.url || '') : '',
      taskId: a.taskId || '',
      rel: a.rel || '',
      openKind: a.external && a.url ? 'link' : 'artifact',
    };
  }

  function normalizeLocal(it) {
    return {
      kind: 'local',
      name: it.name || it.path || '未命名文件',
      sub: joinMeta([it.dir || '', fmtSize(it.size)]),
      path: it.path || '',
      url: '',
      openKind: 'path',
    };
  }

  /** 合并三路结果：归档与产物按任务 + rel 去重，本机按绝对路径去重 */
  function buildGroups(state) {
    if (!state) return [];
    const docs = (state.docs || []).map(normalizeDoc);
    const docsKeys = new Set(docs.map(doubaoKey));
    const artifacts = (state.artifacts || [])
      .map(normalizeArtifact)
      .filter((it) => !docsKeys.has(doubaoKey(it)));
    const seenPaths = new Set(
      docs.concat(artifacts).map((it) => it.path).filter(Boolean)
    );
    const local = (state.local || [])
      .map(normalizeLocal)
      .filter((it) => !it.path || !seenPaths.has(it.path));

    const groups = [];
    if (docs.length) groups.push({ kind: 'docs', title: '豆包 · 归档文档', items: docs });
    if (artifacts.length) groups.push({ kind: 'artifacts', title: '豆包 · 产物', items: artifacts });
    if (local.length) groups.push({ kind: 'local', title: '本机文件', items: local });
    return groups;
  }

  return { itemKey, buildGroups };
})();
