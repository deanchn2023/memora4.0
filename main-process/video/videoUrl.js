'use strict';

/**
 * 从 Agent 回复中挑选可下载的成片直链。
 *
 * 回复里可能同时出现成片直链和网盘页面（如 gofile.io），
 * 必须优先选择 .mp4/.mov 等视频文件地址，避免下载到 HTML 页面。
 */

const VIDEO_FILE_RE = /\.(mp4|mov|webm|m4v|mkv|avi)$/i;
const NON_DIRECT_HOST_RE = /(^|\.)(gofile\.io|drive\.google\.com|dropbox\.com|pan\.baidu\.com|aliyundrive\.com|weiyun\.com|123pan\.com)$/i;

function normaliseCandidate(raw) {
  return String(raw == null ? '' : raw).trim()
    .replace(/[)\].,;:!?，。；：！？、\]）】」』]+$/u, '');
}

function isInternalUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.pathname.startsWith('/mnt/') || parsed.pathname.includes('/mnt/session/outputs/');
  } catch (_) {
    return false;
  }
}

function urlScore(url) {
  let score = 0;
  try {
    const parsed = new URL(url);
    if (VIDEO_FILE_RE.test(parsed.pathname)) score += 5;
    else score -= 1;
    if (/(^|\.)volces\.com$/i.test(parsed.hostname)) score += 2;
    if (NON_DIRECT_HOST_RE.test(parsed.hostname)) score -= 6;
  } catch (_) {
    score -= 10;
  }
  return score;
}

/** 支持 Markdown 链接、裸 https URL、反引号包裹的 URL；保留查询参数 */
function extractVideoUrl(text) {
  const source = String(text == null ? '' : text);
  const candidates = [];
  const markdown = /\[[^\]]*\]\((https:\/\/[^\s)]+)\)/g;
  let match;
  while ((match = markdown.exec(source))) candidates.push(match[1]);
  const bare = source.match(/https:\/\/[^\s<>"'`\u3000]+/g) || [];
  candidates.push(...bare);

  let result = null;
  let best = -Infinity;
  for (const raw of candidates) {
    const url = normaliseCandidate(raw);
    if (!url || !/^https:\/\//i.test(url)) continue;
    if (isInternalUrl(url)) continue;
    const score = urlScore(url);
    if (score >= best) {
      best = score;
      result = url;
    }
  }
  return result;
}

module.exports = { extractVideoUrl, normaliseCandidate, isInternalUrl, urlScore };
