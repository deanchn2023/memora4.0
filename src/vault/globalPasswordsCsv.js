/**
 * src/vault/globalPasswordsCsv.js
 * 全部密码·CSV 解析与序列化（纯格式匹配，不调用任何模型）
 *
 * 兼容 Chrome 导出格式：name,url,username,password,note
 * 支持 BOM、引号字段、字段内逗号/换行、"" 转义；
 * 无表头时按 name,url,username,password,note 位置解析。
 */
'use strict';

const FIELDS = ['name', 'url', 'username', 'password', 'note'];

const HEADER_ALIASES = {
  name: ['name', 'title', '名称'],
  url: ['url', 'website', 'login_url', 'loginurl', '网址', '链接'],
  username: ['username', 'user', 'login', 'account', '用户名', '账号'],
  password: ['password', 'passwd', 'pwd', '密码'],
  note: ['note', 'notes', 'comment', 'remark', '备注'],
};

function stripBom(text) {
  const s = String(text == null ? '' : text);
  return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

/** RFC4180 风格解析，返回二维数组 */
function parseRows(text) {
  const src = stripBom(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** 识别表头列位；不是表头则返回 null */
function detectHeader(row) {
  const cells = row.map(c => String(c || '').trim().toLowerCase());
  const idx = {};
  Object.keys(HEADER_ALIASES).forEach((key) => {
    const pos = cells.findIndex(c => HEADER_ALIASES[key].indexOf(c) >= 0);
    if (pos >= 0) idx[key] = pos;
  });
  if (idx.password === undefined) return null;
  if (idx.url === undefined && idx.name === undefined) return null;
  return idx;
}

function rowToItem(cells, idx) {
  const out = {};
  FIELDS.forEach((key, fallbackPos) => {
    const pos = idx && idx[key] !== undefined ? idx[key] : fallbackPos;
    const raw = pos >= 0 && pos < cells.length ? cells[pos] : '';
    out[key] = String(raw == null ? '' : raw).trim();
  });
  return out;
}

/**
 * 解析 CSV 文本
 * @returns {{items: Array<{name,url,username,password,note}>, invalid: number}}
 * invalid 仅统计明显无用的行（密码为空且无站点名），其余交给 store 再校验。
 */
function parseCsv(text) {
  const rows = parseRows(text).filter(row => row.some(c => String(c || '').trim() !== ''));
  if (!rows.length) return { items: [], invalid: 0 };
  let idx = null;
  let start = 0;
  const head = detectHeader(rows[0]);
  if (head) { idx = head; start = 1; }
  const items = [];
  let invalid = 0;
  for (let i = start; i < rows.length; i += 1) {
    const item = rowToItem(rows[i], idx);
    if (!item.password && !item.url && !item.name) { invalid += 1; continue; }
    items.push(item);
  }
  return { items, invalid };
}

function escapeCell(value) {
  const s = String(value == null ? '' : value);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** 序列化为 Chrome 兼容 CSV（不含 BOM） */
function toCsv(items) {
  const lines = [FIELDS.join(',')];
  (Array.isArray(items) ? items : []).forEach((item) => {
    const row = item && typeof item === 'object' ? item : {};
    lines.push(FIELDS.map(key => escapeCell(row[key])).join(','));
  });
  return lines.join('\n') + '\n';
}

module.exports = { parseCsv, toCsv, parseRows, FIELDS };
