/**
 * localAuthUI.js
 * 登录弹窗「本地登录 / 本地注册 / 重置密码」交互（仅功能开关打开时启用）
 * - 显示模式切换 tab；组织 / 本地互不影响
 * - 本地账号支持用户名 / 手机号登录
 * - 重置密码：输入手机号后自动生成并填入模拟验证码，提交新密码即完成
 */
(function () {
  const api = window.electronAPI;
  if (!api) return;
  let flags;
  try { flags = api.featureFlags() || {}; } catch (_) { return; }
  if (!flags.localAuth) return;

  const MOBILE_RE = /^1[3-9]\d{9}$/;
  let codeTimer = null;
  let resetOrigin = 'localLogin'; // 从哪个分区进入重置，返回时回到原处

  function $(id) { return document.getElementById(id); }
  function t(key) {
    if (window.i18n && typeof window.i18n.t === 'function') return window.i18n.t(key);
    if (window.t) return window.t(key);
    return key;
  }

  function showError(el, code, retryAfter) {
    let msg = t('login.err_' + code);
    if (msg === 'login.err_' + code) msg = t('login.err_INTERNAL');
    if (code === 'USER_LOCKED' && retryAfter) {
      msg = t('login.err_USER_LOCKED_TIME').replace('{s}', retryAfter);
    }
    el.textContent = msg;
    el.classList.remove('hidden');
  }
  function clearError(el) { el.textContent = ''; el.classList.add('hidden'); }

  function showSection(which) {
    $('orgLoginSection').classList.toggle('hidden', which !== 'org');
    $('localLoginSection').classList.toggle('hidden', which !== 'localLogin');
    $('localRegisterSection').classList.toggle('hidden', which !== 'localRegister');
    $('localResetSection').classList.toggle('hidden', which !== 'localReset');
  }

  function setMode(mode) {
    document.querySelectorAll('#loginModeTabs .login-mode-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.mode === mode));
    if (mode === 'org') showSection('org');
    else showSection('localLogin');
  }

  async function handleLocalLogin() {
    const account = $('localLoginUser').value.trim();
    const password = $('localLoginPass').value;
    const rememberMe = $('localLoginRemember').checked;
    const errEl = $('localLoginError');
    const btn = $('localLoginBtn');
    clearError(errEl);
    if (!account || !password) { showError(errEl, 'MISSING_FIELDS'); return; }

    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = t('login.submitting');
    try {
      const res = await api.localAuthLogin({ account, password, rememberMe });
      if (!res.success) showError(errEl, res.errorCode || 'INTERNAL', res.retryAfter);
      // 成功后 auth:changed 由守卫与 App 接管（解锁、刷新头部）
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function handleLocalRegister() {
    const username = $('localRegUser').value.trim();
    const password = $('localRegPass').value;
    const confirm = $('localRegPassConfirm').value;
    const displayName = $('localRegDisplayName').value.trim();
    const email = $('localRegEmail').value.trim();
    const mobile = $('localRegMobile') ? $('localRegMobile').value.trim() : '';
    const errEl = $('localRegisterError');
    const btn = $('localRegSubmitBtn');
    clearError(errEl);

    if (password !== confirm) { showError(errEl, 'PASSWORD_MISMATCH'); return; }

    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = t('login.submitting');
    try {
      const res = await api.localAuthRegister({ username, password, displayName, email, mobile });
      if (!res.success) showError(errEl, res.errorCode || 'INTERNAL', res.retryAfter);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  /** 打开重置分区（组织登录 / 本地登录两处入口共用） */
  function openReset(origin) {
    resetOrigin = origin || 'localLogin';
    $('loginModeTabs')?.classList.remove('hidden');
    clearError($('resetError'));
    showSection('localReset');
    document.querySelectorAll('#loginModeTabs .login-mode-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.mode === 'local'));
    const m = $('resetMobile').value.trim();
    if (MOBILE_RE.test(m)) requestResetCode(true);
    else setTimeout(() => $('resetMobile').focus(), 30);
  }

  /** 生成模拟验证码并自动填入输入框 */
  async function requestResetCode(auto) {
    const errEl = $('resetError');
    const hintEl = $('resetCodeHint');
    const mobile = $('resetMobile').value.trim();
    if (!MOBILE_RE.test(mobile)) {
      if (!auto) showError(errEl, 'INVALID_MOBILE');
      return;
    }
    const btn = $('resetSendCodeBtn');
    btn.disabled = true;
    try {
      const res = await api.localAuthResetCode({ mobile });
      if (!res || !res.success) {
        showError(errEl, (res && res.errorCode) || 'INTERNAL');
        return;
      }
      $('resetCode').value = res.code;
      clearError(errEl);
      hintEl.textContent = t('login.mockCodeHint')
        .replace('{code}', res.code)
        .replace('{s}', res.expiresIn || 300);
      hintEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  }

  async function handleReset() {
    const mobile = $('resetMobile').value.trim();
    const code = $('resetCode').value.trim();
    const pwd = $('resetPass').value;
    const confirm = $('resetPassConfirm').value;
    const errEl = $('resetError');
    const btn = $('resetSubmitBtn');
    clearError(errEl);

    if (!MOBILE_RE.test(mobile)) { showError(errEl, 'INVALID_MOBILE'); return; }
    if (!/^\d{6}$/.test(code)) { showError(errEl, 'CODE_INVALID'); return; }
    if (pwd.length < 6) { showError(errEl, 'PASSWORD_TOO_SHORT'); return; }
    if (pwd !== confirm) { showError(errEl, 'PASSWORD_MISMATCH'); return; }

    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = t('login.submitting');
    try {
      const res = await api.localAuthResetPassword({ mobile, code, newPassword: pwd });
      if (!res.success) {
        showError(errEl, res.errorCode || 'INTERNAL');
        return;
      }
      // 成功即建立本地会话：清空表单，auth:changed 会关闭弹窗
      $('resetPass').value = '';
      $('resetPassConfirm').value = '';
      $('resetCodeHint').classList.add('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function bind() {
    const tabs = $('loginModeTabs');
    tabs.classList.remove('hidden');
    tabs.querySelectorAll('.login-mode-btn').forEach(b =>
      b.addEventListener('click', () => setMode(b.dataset.mode)));

    $('localLoginBtn').addEventListener('click', handleLocalLogin);
    $('localLoginPass').addEventListener('keydown', e => { if (e.key === 'Enter') handleLocalLogin(); });
    $('localLoginUser').addEventListener('keydown', e => { if (e.key === 'Enter') $('localLoginPass').focus(); });

    $('localGoRegister').addEventListener('click', () => showSection('localRegister'));
    $('localBackToLogin').addEventListener('click', () => showSection('localLogin'));

    $('localRegSubmitBtn').addEventListener('click', handleLocalRegister);
    $('localRegPassConfirm').addEventListener('keydown', e => { if (e.key === 'Enter') handleLocalRegister(); });

    // 找回密码：本地登录页 + 组织登录页都可进入（组织账号密码由服务端管理，
    // 本地找回会用同一手机号建立/恢复本机账号，保证仍可登录使用）
    $('localGoReset').addEventListener('click', () => openReset('localLogin'));
    $('orgGoReset')?.addEventListener('click', () => openReset('org'));
    $('resetBackToLogin').addEventListener('click', () => {
      if (resetOrigin === 'org') { showSection('org'); setMode('org'); }
      else showSection('localLogin');
    });
    $('resetSendCodeBtn').addEventListener('click', () => requestResetCode(false));
    $('resetMobile').addEventListener('input', () => {
      clearTimeout(codeTimer);
      const m = $('resetMobile').value.trim();
      if (MOBILE_RE.test(m)) codeTimer = setTimeout(() => requestResetCode(true), 300);
    });
    $('resetSubmitBtn').addEventListener('click', handleReset);
    $('resetPassConfirm').addEventListener('keydown', e => { if (e.key === 'Enter') handleReset(); });

    // 默认分区：未登录且无本地用户 → 直接展示本地注册（无需手机号/短信）；
    // 已有本地用户 → 本地登录；已登录或查询失败 → 组织账号（弹窗默认隐藏）。
    // app.js 的柔性门控稍后会按同一规则再校正一次，此处仅为首屏更快呈现。
    api.authGetState()
      .then(s => {
        if (!s || s.isLoggedIn) { setMode('org'); return; }
        if (s.hasLocalUsers) setMode('local');
        else {
          document.querySelectorAll('#loginModeTabs .login-mode-btn').forEach(b =>
            b.classList.toggle('active', b.dataset.mode === 'local'));
          showSection('localRegister');
        }
      })
      .catch(() => setMode('org'));
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
