'use strict';

/**
 * 豆包交付物 → 飞书云盘归档
 *
 * 任务完成后，把产物（本地 Office 文件 / 飞书在线文档）按类别归档到
 * 「Agent归档 / <类别>」目录，并把新的飞书地址回填到产物对象：
 *   artifact.remoteUrl / remoteName / archiveCategory
 *
 * - 默认开启；`pet.doubao.feishuArchive` 设为 false 时静默跳过。
 * - lark-cli 未安装 / 未授权 / 单条失败时只记录日志，不阻断任务提醒。
 * - 上传成功不回删本地原文件（移动语义仅在飞书侧建立归档副本）。
 * - 通过用户级缓存避免同一文件重复上传。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const { fileURLToPath } = require('url');
const { app } = require('electron');

const ROOT_NAME = 'Agent归档';
const CACHE_FILE = 'doubao-feishu-archive.json';
const CLI_TIMEOUT_MS = 60000;
const MAX_ARTIFACTS = 10;

const DOC_HOST = /(^|\.)(feishu\.cn|feishu-pre\.cn|larksuite\.com|larkoffice\.com)$/i;
const DOC_PATH = /^\/(docx|docs|sheets|base|wiki|mindnotes|slides|file|drive)\//i;

const LOCAL_RULES = [
  { name: 'Office文档', re: /\.(doc|docx|rtf|odt|pages|xls|xlsx|csv|numbers|ods|ppt|pptx|key|odp|pdf)$/i },
  { name: '文本资料', re: /\.(md|markdown|txt|html?|json|xml|yaml|yml)$/i },
  { name: '图片', re: /\.(png|jpg|jpeg|gif|webp|svg|bmp|tiff?|heic)$/i },
  { name: '音视频', re: /\.(mp3|wav|m4a|aac|flac|ogg|mp4|mov|mkv|webm|avi)$/i },
  { name: '压缩包', re: /\.(zip|rar|7z|tar|gz)$/i },
];

const ONLINE_CATEGORY = {
  docx: '在线文档',
  doc: '在线文档',
  mindnote: '在线文档',
  wiki: '在线文档',
  sheet: '在线表格',
  bitable: '多维表格',
  slides: '在线演示',
  file: '云文件',
};

function _cachePath() {
  return path.join(app.getPath('userData'), CACHE_FILE);
}

function _loadCache(log) {
  try {
    const raw = JSON.parse(fs.readFileSync(_cachePath(), 'utf8'));
    return {
      root: raw.root || '',
      folders: raw.folders && typeof raw.folders === 'object' ? raw.folders : {},
      uploaded: raw.uploaded && typeof raw.uploaded === 'object' ? raw.uploaded : {},
      moved: raw.moved && typeof raw.moved === 'object' ? raw.moved : {},
    };
  } catch (_) {
    return { root: '', folders: {}, uploaded: {}, moved: {} };
  }
}

function _saveCache(cache, log) {
  try {
    fs.mkdirSync(path.dirname(_cachePath()), { recursive: true });
    fs.writeFileSync(_cachePath(), JSON.stringify(cache, null, 2));
  } catch (e) {
    try { log.warn('[FeishuArchive] cache save failed:', e.message); } catch (_) {}
  }
}

function _larkBin() {
  const candidates = [];
  try {
    const found = execFileSync('which', ['lark-cli'], { encoding: 'utf8' }).trim();
    if (found) candidates.push(found);
  } catch (_) {}
  candidates.push(
    path.join(os.homedir(), '.local', 'bin', 'lark-cli'),
    '/opt/homebrew/bin/lark-cli',
    '/usr/local/bin/lark-cli'
  );
  for (const bin of candidates) {
    try {
      if (bin && fs.statSync(bin).isFile()) return bin;
    } catch (_) {}
  }
  return null;
}

function _run(args, log) {
  const bin = _larkBin();
  if (!bin) return Promise.resolve({ ok: false, error: 'lark-cli-not-found' });
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: 'utf8', timeout: CLI_TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, error: (stderr || stdout || err.message || '').slice(0, 300) });
        return;
      }
      try {
        resolve({ ok: true, data: JSON.parse(stdout) });
      } catch (_) {
        resolve({ ok: false, error: 'lark-cli 返回数据不是合法 JSON' });
      }
    });
  });
}

/** 递归查找字段（CLI 不同版本可能嵌套在 data 下） */
function _pick(root, key) {
  if (!root || typeof root !== 'object') return '';
  if (typeof root[key] === 'string' && root[key]) return root[key];
  for (const value of Object.values(root)) {
    if (value && typeof value === 'object') {
      const found = _pick(value, key);
      if (found) return found;
    }
  }
  return '';
}

function _payload(res) {
  return (res && res.data && (res.data.data || res.data)) || {};
}

function _localPath(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (/^file:\/\//i.test(url)) {
    try { return fileURLToPath(url); } catch (_) { return ''; }
  }
  if (url.startsWith('~/')) return path.join(os.homedir(), url.slice(2));
  if (url.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(url)) return url;
  return '';
}

function _docPath(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (!DOC_HOST.test(u.hostname)) return null;
    if (!DOC_PATH.test(u.pathname)) return null;
    if (/^\/drive\/folder\//i.test(u.pathname)) return null;
    return u;
  } catch (_) {
    return null;
  }
}

function _localCategory(filePath) {
  const name = filePath || '';
  for (const rule of LOCAL_RULES) {
    if (rule.re.test(name)) return rule.name;
  }
  return '其他';
}

function _nameOf(a) {
  const raw = String((a && (a.name || a.remoteName)) || '').trim();
  if (raw && !/^https?:/i.test(raw)) return raw;
  const local = _localPath(a && a.url);
  if (local) return path.basename(local);
  return '输出物';
}

function createArchiver(options = {}) {
  const getSetting = options.getSetting || (() => undefined);
  const log = options.log || console;
  const onArchived = options.onArchived || function () {};

  let cache = null;

  function _enabled() {
    const value = getSetting('pet.doubao.feishuArchive');
    return !(value === false || value === 'false' || value === 0 || value === '0');
  }

  function _ensure() {
    if (!cache) cache = _loadCache(log);
    // 文件夹缓存失效（被手动删除）时清空 token，下次重新创建
    return cache;
  }

  async function _createFolder(name, parentToken) {
    const args = ['drive', '+create-folder', '--name', name, '--json'];
    if (parentToken) args.push('--folder-token', parentToken);
    const res = await _run(args, log);
    if (!res.ok) throw new Error(res.error || 'create-folder-failed');
    const token = _pick(_payload(res), 'folder_token');
    if (!token) throw new Error('create-folder-token-missing');
    return token;
  }

  async function _folder(category) {
    const data = _ensure();
    if (!data.root) {
      data.root = await _createFolder(ROOT_NAME, '');
      _saveCache(data, log);
    }
    if (data.folders[category]) return data.folders[category];
    data.folders[category] = await _createFolder(category, data.root);
    _saveCache(data, log);
    return data.folders[category];
  }

  async function _archiveLocal(a, local) {
    const data = _ensure();
    let stat = null;
    try { stat = fs.statSync(local); } catch (_) { return null; }
    if (!stat.isFile()) return null;

    const key = `file:${local}:${stat.size}:${Math.round(stat.mtimeMs)}`;
    if (data.uploaded[key]) return data.uploaded[key];

    const category = _localCategory(local);
    const folderToken = await _folder(category);
    const res = await _run([
      'drive', '+upload',
      '--file', local,
      '--folder-token', folderToken,
      '--name', path.basename(local),
      '--json',
    ], log);
    if (!res.ok) throw new Error(res.error || 'upload-failed');

    const payload = _payload(res);
    const record = {
      url: _pick(payload, 'url'),
      token: _pick(payload, 'file_token'),
      name: _pick(payload, 'name') || path.basename(local),
      category,
    };
    data.uploaded[key] = record;
    _saveCache(data, log);
    return record;
  }

  async function _archiveOnline(a, url) {
    const data = _ensure();
    const key = `doc:${url.href}`;
    if (data.moved[key]) return data.moved[key];

    const inspect = await _run(['drive', '+inspect', '--url', url.href, '--json'], log);
    if (!inspect.ok) throw new Error(inspect.error || 'inspect-failed');
    const info = _payload(inspect);
    const type = _pick(info, 'type');
    const token = _pick(info, 'token');
    const category = ONLINE_CATEGORY[type];
    if (!token || !category) return null;

    const folderToken = await _folder(category);
    const move = await _run([
      'drive', '+move',
      '--file-token', token,
      '--type', type,
      '--folder-token', folderToken,
      '--json',
    ], log);
    if (!move.ok) throw new Error(move.error || 'move-failed');

    const record = {
      url: _pick(info, 'url') || url.href,
      token,
      name: _pick(info, 'title') || _nameOf(a),
      category,
    };
    data.moved[key] = record;
    _saveCache(data, log);
    return record;
  }

  /**
   * 归档单个任务的全部产物；成功时直接写入 artifact.remoteUrl。
   * @returns {Promise<{ok:boolean, changed:boolean, archived:Array}>}
   */
  async function archiveEntry(entry) {
    if (!_enabled()) return { ok: false, changed: false, archived: [], reason: 'disabled' };
    const artifacts = Array.isArray(entry && entry.artifacts) ? entry.artifacts : [];
    if (!artifacts.length) return { ok: false, changed: false, archived: [], reason: 'empty' };

    const archived = [];
    for (const a of artifacts.slice(0, MAX_ARTIFACTS)) {
      try {
        const local = _localPath(a && a.url);
        const online = local ? null : _docPath(a && a.url);
        let record = null;
        if (local) record = await _archiveLocal(a, local);
        else if (online) record = await _archiveOnline(a, online);
        if (!record || !record.url) continue;
        a.remoteUrl = record.url;
        a.remoteName = record.name || _nameOf(a);
        a.archiveCategory = record.category || '';
        archived.push(record);
      } catch (e) {
        try { log.warn('[FeishuArchive] artifact failed:', e.message); } catch (_) {}
      }
    }

    if (archived.length) {
      try { onArchived(entry, archived); } catch (_) {}
    }
    return { ok: archived.length > 0, changed: archived.length > 0, archived };
  }

  return { archiveEntry, enabled: _enabled };
}

module.exports = { createArchiver, ROOT_NAME };
