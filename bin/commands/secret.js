/**
 * bin/commands/secret.js
 * memora secret search|copy — 跨工程检索并复用已保存的密钥
 *
 * 约定：
 *  - 依赖 Memora 应用在线且研发库已解锁（密钥值只存在于加密档案）；
 *  - 默认只输出掩码值，--reveal 才返回明文；--json 同样遵循此规则；
 *  - copy 只汇报键名与结果，不回显值；
 *  - 复制到工程时与目标「工程 + 环境」的最新档案合并后生成新版本。
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** 全局共享密钥库：由「全部密钥 → 导入密钥」写入，不隶属任何工程 */
const SHARED_PROJECT = { id: 'shared', name: '全局共享' };

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function strFlag(flags, ...names) {
  for (const name of names) {
    if (flags[name] !== undefined && flags[name] !== true && flags[name] !== '') return String(flags[name]);
  }
  return '';
}

function maskValue(value) {
  const s = String(value == null ? '' : value);
  if (!s) return '（空）';
  if (s.length <= 8) return '••••••';
  return s.slice(0, 4) + '…' + s.slice(-2);
}

function matchQuery(item, query) {
  const needle = query.toLowerCase();
  return [item.key, item.projectName, item.projectId, item.environment, item.kind]
    .some(v => String(v || '').toLowerCase().includes(needle));
}

/** 读取全局最新密钥条目（含明文值，仅本地进程内使用） */
async function fetchOverview(helpers) {
  try {
    return await helpers.request('GET', '/api/engineering/secrets/overview');
  } catch (e) {
    if (e.message === 'ERR_GATEWAY_DOWN' || e.message === '请求超时') throw fail('GATEWAY_DOWN');
    throw e;
  }
}

async function resolveSource(helpers, ref) {
  if (/^eng_/.test(ref)) {
    return helpers.request('GET', '/api/engineering/projects/' + encodeURIComponent(ref));
  }
  const abs = path.resolve(process.cwd(), ref);
  return helpers.request('GET', '/api/engineering/projects?path=' + encodeURIComponent(abs));
}

/** 目标工程：未登记时自动按当前目录/路径登记 */
async function ensureProject(helpers, ref) {
  const value = String(ref || '').trim() || '.';
  if (value === SHARED_PROJECT.id) return SHARED_PROJECT;
  if (/^eng_/.test(value)) {
    return helpers.request('GET', '/api/engineering/projects/' + encodeURIComponent(value));
  }
  const abs = path.resolve(process.cwd(), value);
  try {
    return await helpers.request('GET', '/api/engineering/projects?path=' + encodeURIComponent(abs));
  } catch (e) {
    if (!String(e.message).includes('PROJECT_NOT_FOUND')) throw e;
  }
  return helpers.request('POST', '/api/engineering/projects', {
    name: path.basename(abs),
    rootPath: abs,
    source: 'cli',
  });
}

async function selectItems(helpers, flags) {
  const query = strFlag(flags, 'query', 'q');
  const keys = strFlag(flags, 'keys').split(',').map(s => s.trim()).filter(Boolean);
  const fromEnv = strFlag(flags, 'from-env');
  const kind = strFlag(flags, 'kind');
  const fromRef = strFlag(flags, 'from-project', 'from');
  if (!query && !keys.length && !fromRef) throw fail('SELECTION_REQUIRED');

  let items = await fetchOverview(helpers);
  if (fromRef) {
    const direct = items.some(item => item.projectId === fromRef || item.projectName === fromRef);
    if (direct) {
      items = items.filter(item => item.projectId === fromRef || item.projectName === fromRef);
    } else {
      const project = await resolveSource(helpers, fromRef);
      items = items.filter(item => item.projectId === project.id);
    }
  }
  if (query) items = items.filter(item => matchQuery(item, query));
  if (keys.length) items = items.filter(item => keys.includes(item.key));
  if (fromEnv) items = items.filter(item => item.environment === fromEnv);
  if (kind) items = items.filter(item => item.kind === kind);
  const limit = parseInt(flags.limit, 10);
  if (limit > 0) items = items.slice(0, limit);
  return items;
}

/** 同名同字段的密钥若来自多个不同值，必须由 --from-project / --from-env 收敛 */
function dedupeItems(items) {
  const map = new Map();
  for (const item of items) {
    const gid = item.kind + '::' + item.key + '::' + item.field;
    if (!map.has(gid)) map.set(gid, { item, values: new Set() });
    map.get(gid).values.add(String(item.value));
  }
  const chosen = [];
  const ambiguous = [];
  for (const group of map.values()) {
    if (group.values.size > 1) ambiguous.push(group.item.key);
    else chosen.push(group.item);
  }
  if (ambiguous.length) {
    throw fail('AMBIGUOUS_SECRET',
      '以下密钥存在多个不同值：' + Array.from(new Set(ambiguous)).join('、') +
      '；请用 --from-project / --from-env 指定来源');
  }
  return chosen;
}

function validateOut(outPath) {
  if (!outPath || !path.isAbsolute(outPath)) throw fail('INVALID_OUT_PATH');
  const normalized = path.normalize(outPath);
  if (normalized.split(path.sep).includes('..')) throw fail('INVALID_OUT_PATH');
  return normalized;
}

function envLine(key, value) {
  const str = String(value);
  if (/[\s"'#]/.test(str) || str === '') {
    return key + '="' + str.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }
  return key + '=' + str;
}

function writeOutFile(items, outPath) {
  const file = validateOut(outPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = items.map(item => envLine(item.key, item.value));
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (_) { /* ignore */ }
  return { envFile: file, keys: items.map(item => item.key), total: items.length };
}

async function importToProject(helpers, flags, items) {
  const project = await ensureProject(helpers, strFlag(flags, 'to-project', 'to') || '.');
  const data = await helpers.request('POST', '/api/engineering/secrets/import', {
    projectId: project.id,
    environment: strFlag(flags, 'env') || 'production',
    overwrite: !!flags.overwrite,
    source: 'cli',
    items: items.map(item => ({
      kind: item.kind === 'credential' ? 'credential' : 'var',
      key: item.key,
      field: item.field,
      value: item.value,
      classification: item.classification,
    })),
  });
  return Object.assign({ project: { id: project.id, name: project.name } }, data);
}

/* ---------- 命令实现 ---------- */

async function search(helpers, flags) {
  const items = await selectItems(helpers, flags);
  const reveal = !!flags.reveal;
  return {
    total: items.length,
    items: items.map(item => {
      const row = {
        key: item.key,
        field: item.field,
        kind: item.kind,
        classification: item.classification,
        projectId: item.projectId,
        projectName: item.projectName,
        environment: item.environment,
        version: item.version,
        maskedValue: maskValue(item.value),
        updatedAt: item.updatedAt,
      };
      if (reveal) row.value = item.value;
      return row;
    }),
  };
}

async function copy(helpers, flags) {
  const items = dedupeItems(await selectItems(helpers, flags));
  if (!items.length) throw fail('SECRET_NOT_FOUND');
  const outPath = strFlag(flags, 'out');
  const toProject = strFlag(flags, 'to-project', 'to');
  if (!outPath && !toProject) throw fail('TARGET_REQUIRED');

  const result = { keys: items.map(item => item.key), total: items.length };
  if (outPath) Object.assign(result, writeOutFile(items, outPath));
  if (toProject) Object.assign(result, await importToProject(helpers, flags, items));
  return result;
}

/* ---------- 输出 ---------- */

function render(action, data, helpers) {
  const out = helpers.out;
  if (action === 'search') {
    out.line('密钥共 ' + data.total + ' 条');
    out.table(data.items, [
      { key: 'key', label: '密钥' },
      { key: 'maskedValue', label: '值' },
      { key: 'projectName', label: '工程' },
      { key: 'environment', label: '环境' },
      { key: 'classification', label: '分类' },
    ]);
    return;
  }
  if (action === 'copy') {
    if (data.project) {
      out.line('✓ 已导入 ' + data.imported.length + ' 个密钥 → ' + data.project.name +
        ' (' + data.project.id + ') · ' + (data.profile ? 'v' + data.profile.version : '无变更'));
    }
    if (data.skipped && data.skipped.length) {
      out.line('· 跳过 ' + data.skipped.length + ' 个：' +
        data.skipped.map(s => s.key + '（' + s.reason + '）').join('、'));
    }
    if (data.envFile) out.line('✓ 已写入文件 ' + data.envFile + '（权限 600，用完请删除）');
    return;
  }
  out.json(data);
}

async function run(action, flags, _positional, helpers) {
  try {
    let data;
    if (action === 'search' || action === 'list') data = await search(helpers, flags);
    else if (action === 'copy') data = await copy(helpers, flags);
    else throw fail('UNKNOWN_COMMAND', '未知操作: memora secret ' + action + '（支持 search / copy）');
    if (flags && flags.json) {
      console.log(JSON.stringify({ ok: true, data }));
    } else {
      render(action === 'list' ? 'search' : action, data, helpers);
    }
    return data;
  } catch (e) {
    const error = (e && (e.code || e.message)) || 'ERROR';
    if (flags && flags.json) console.log(JSON.stringify({ ok: false, error, message: e.message }));
    console.error('✗ ' + error + (e.message && e.message !== error ? ': ' + e.message : ''));
    process.exitCode = 1;
    return null;
  }
}

module.exports = { run };
