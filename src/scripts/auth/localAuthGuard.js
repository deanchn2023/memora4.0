/**
 * localAuthGuard.js
 * 登录为「可选项」后的轻量守卫（仅当本地登录功能开关打开时安装）
 * - 不再拦截任何用户操作、不再给 body 加 app-locked：未登录也能直接使用主界面
 * - 仅做两件事：
 *   1) 兜底确保 body.app-locked 不存在、登录弹窗 ❌ 按钮可用（弹窗可关闭）
 *   2) 登录成功后兜底关闭登录弹窗
 * - 启动时的柔性登录提示（显示弹窗、默认分区）由 app.js _enforceLocalAuthGate 统一管理
 * 注意：本文件在 <head> 尽早加载，此时 DOM 可能尚未就绪。
 */
(function () {
  const api = window.electronAPI;
  if (!api) return;

  let flags;
  try { flags = api.featureFlags() || {}; } catch (_) { return; }
  if (!flags.localAuth) return;

  function apply(isLoggedIn) {
    // 新语义：永不锁定主界面（并清理历史版本可能残留的锁定态）
    document.body.classList.remove('app-locked');
    const closeBtn = document.getElementById('closeLoginBtn');
    if (closeBtn) {
      closeBtn.style.display = '';
      closeBtn.classList.remove('hidden');
    }
    if (isLoggedIn) {
      document.getElementById('loginModal')?.classList.add('hidden');
    }
  }

  function init() {
    apply(false);
    api.authGetState()
      .then(s => apply(!!(s && s.isLoggedIn)))
      .catch(() => {});
    if (api.onAuthChanged) api.onAuthChanged(s => apply(!!(s && s.isLoggedIn)));
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', init);
  else init();
})();
