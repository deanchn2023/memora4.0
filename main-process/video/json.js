'use strict';

/**
 * 视频模块的 JSON / 字段清洗小工具。
 * 纯函数，不依赖 electron，不做 IO。
 */

/** 去掉 markdown 代码围栏（```json ... ``` 或 ``` ... ```） */
function stripFence(text) {
  const raw = String(text == null ? '' : text).trim();
  const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return match && match[1] ? match[1].trim() : raw;
}

function tryParse(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return undefined;
  }
}

/**
 * 从模型输出中提取 JSON：先去围栏，再整体解析；
 * 失败则取第一个 { 到最后一个 }（或 [ 到最后一个 ]）再解析。
 * 解析失败返回 null。
 */
function extractJson(text) {
  const source = stripFence(text);
  if (!source) return null;
  const direct = tryParse(source);
  if (direct !== undefined) return direct;
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const start = source.indexOf(open);
    const end = source.lastIndexOf(close);
    if (start === -1 || end <= start) continue;
    const parsed = tryParse(source.slice(start, end + 1));
    if (parsed !== undefined) return parsed;
  }
  return null;
}

function toInt(value, fallback = 0, min = -Infinity, max = Infinity) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function safeString(value, max = 200) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return '';
  return String(value).trim().slice(0, Math.max(0, max));
}

/** 保留换行的截断，用于代码材料与旁白 */
function clampText(value, max = 2000) {
  const text = String(value == null ? '' : value);
  return text.length > max ? text.slice(0, max) : text;
}

module.exports = { extractJson, toInt, safeString, clampText };
