// ============================================================
// navigationGuard.js - 防止应用窗口被页面内链接导航“顶掉”
//   · 窗口内点击/跳转 http(s)、mailto → 交给系统浏览器打开
//   · 仅放行应用自身的 file:// 页面，其余导航一律拦截
// ============================================================
const path = require('path');
const { shell } = require('electron');
const { pathToFileURL } = require('url');

// 应用自身页面根目录（src/），用于区分「应用内加载」与「外部网页导航」
const SRC_ROOT = pathToFileURL(path.join(__dirname, '..', 'src')).href;

function isAppUrl(url) {
  return String(url || '').startsWith(SRC_ROOT);
}

function openExternally(url) {
  if (!/^(https?|mailto):/i.test(String(url || ''))) return;
  shell.openExternal(url).catch(() => {});
}

/** 给窗口 webContents 安装导航防护（幂等） */
function harden(webContents) {
  if (!webContents || webContents.__memoraNavGuarded) return;
  webContents.__memoraNavGuarded = true;

  webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openExternally(url);
  });
}

module.exports = { harden, isAppUrl };
