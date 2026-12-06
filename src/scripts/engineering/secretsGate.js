// ============================================================
// secretsGate.js — 研发库解锁门（共享）：初始化 / 锁定 / 密码或 Touch ID 解锁
// 供项目密钥页与全局密钥总览复用；解锁成功后补扫全部工程 .env 再回调 onDone。
// ============================================================
(function () {
  'use strict';

  var G = { busy: false };

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function gateCard(icon, title, desc, inner) {
    return '<div class="rdv-gate"><div class="rdv-gate-card"><div class="rdv-gate-icon">' + icon + '</div>' +
      '<h3 class="rdv-panel-title">' + esc(title) + '</h3><p class="rdv-gate-desc">' + esc(desc) + '</p>' + inner + '</div></div>';
  }

  function showRecovery(code, onDone) {
    var body = '<p class="rdv-warn-text">' + esc(t('rdv.sec.recoveryDesc')) + '</p>' +
      '<pre class="rdv-code rdv-recovery-code">' + esc(code || '—') + '</pre>' +
      '<label class="rdv-check"><input type="checkbox" id="rdvRecoverySaved"><span>' + esc(t('rdv.sec.recoveryConfirm')) + '</span></label>';
    ui().modal({
      title: t('rdv.sec.recoveryTitle'),
      body: body,
      dismissable: false,
      actions: [{
        label: t('rdv.confirm'), primary: true,
        onClick: function (close, overlay) {
          var box = overlay.querySelector('#rdvRecoverySaved');
          if (!box || !box.checked) { ui().toast(t('rdv.sec.recoveryRequired'), 'error'); return; }
          close();
          onDone();
        }
      }]
    });
  }

  function renderSetup(el, onDone) {
    el.innerHTML = gateCard('🔐', t('rdv.sec.setupTitle'), t('rdv.sec.setupDesc'),
      '<input type="password" id="rdvSecPw" class="rdv-input" placeholder="' + esc(t('rdv.sec.password')) + '">' +
      '<input type="password" id="rdvSecPw2" class="rdv-input" placeholder="' + esc(t('rdv.sec.confirmPassword')) + '">' +
      '<button type="button" class="rdv-btn primary rdv-gate-btn" id="rdvSecSetup">' + esc(t('rdv.sec.setup')) + '</button>');
    var btn = el.querySelector('#rdvSecSetup');
    btn.addEventListener('click', async function () {
      var pw = el.querySelector('#rdvSecPw').value;
      var pw2 = el.querySelector('#rdvSecPw2').value;
      if (pw.length < 6) { ui().toast(t('rdv.sec.pwShort'), 'error'); return; }
      if (pw !== pw2) { ui().toast(t('rdv.sec.pwMismatch'), 'error'); return; }
      if (G.busy) return;
      G.busy = true; btn.disabled = true;
      try {
        var data = await api().secrets.setup({ password: pw });
        showRecovery(data && data.recoveryCode, onDone);
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      } finally {
        G.busy = false;
        if (btn.isConnected) btn.disabled = false;
      }
    });
  }

  function renderLocked(el, status, onDone) {
    el.innerHTML = gateCard('🔒', t('rdv.sec.lockedTitle'), t('rdv.sec.lockedDesc'),
      '<input type="password" id="rdvSecPw" class="rdv-input" placeholder="' + esc(t('rdv.sec.password')) + '">' +
      '<button type="button" class="rdv-btn primary rdv-gate-btn" id="rdvSecUnlock">' + esc(t('rdv.sec.unlock')) + '</button>' +
      (status.touchAvailable ? '<button type="button" class="rdv-btn rdv-gate-btn" id="rdvSecTouch">' + esc(t('rdv.sec.touchid')) + '</button>' : ''));
    var unlockBtn = el.querySelector('#rdvSecUnlock');
    unlockBtn.addEventListener('click', function () {
      unlock(el.querySelector('#rdvSecPw').value, unlockBtn, false, onDone);
    });
    var touch = el.querySelector('#rdvSecTouch');
    if (touch) {
      touch.addEventListener('click', function () { unlock('', touch, true, onDone); });
      // 本机支持指纹时直接唤起系统刷指纹，无需再点「使用 Touch ID」
      setTimeout(function () {
        if (!G.busy && touch.isConnected) unlock('', touch, true, onDone);
      }, 120);
    }
  }

  async function unlock(password, btn, viaTouch, onDone) {
    if (G.busy) return;
    G.busy = true; btn.disabled = true;
    try {
      if (viaTouch) await api().secrets.touchid();
      else await api().secrets.unlock({ password: password });
      ui().toast(t('rdv.sec.unlockedToast'));
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
      G.busy = false;
      if (btn.isConnected) btn.disabled = false;
      return;
    }
    G.busy = false;
    if (btn.isConnected) btn.disabled = false;
    await rescanEnv();
    onDone();
  }

  /** 解锁后补扫全部工程的 .env / API Key：锁定期间扫描会跳过这些文件 */
  async function rescanEnv() {
    try {
      ui().toast(t('rdv.sec.envScanning'));
      var res = await api().projects.scanEnv();
      if (res) {
        ui().toast(t('rdv.sec.envScanned', {
          projects: res.projects || 0, files: res.files || 0, envs: res.environments || 0
        }));
        if (res.failed) ui().toast(t('rdv.sec.envScanFailed', { n: res.failed }), 'error');
      }
    } catch (e) {
      if (!(e && e.code === 'LOCKED')) ui().toast(ui().errorText(e), 'error');
    }
  }

  /**
   * @param {HTMLElement} el 容器
   * @param {object} status { initialized, unlocked, touchAvailable }
   * @param {Function} onDone 初始化/解锁完成后回调
   */
  function render(el, status, onDone) {
    var done = typeof onDone === 'function' ? onDone
      : function () { if (window.EngineeringView) window.EngineeringView.refresh(); };
    if (!status || !status.initialized) return renderSetup(el, done);
    if (!status.unlocked) return renderLocked(el, status, done);
    done();
  }

  window.SecretsGate = { render: render, rescanEnv: rescanEnv };
})();
