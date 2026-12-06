// ============================================================
// globalSecretsImport.js — 全部密钥·导入
// 按行解析 export KEY="value" / KEY=value，纯格式匹配，不调用任何模型。
// 保存到「全局共享」密钥库（projectId=shared, environment=shared）。
// ============================================================
(function () {
  'use strict';

  var SHARED_PROJECT_ID = 'shared';
  var SHARED_ENVIRONMENT = 'shared';
  var SAMPLE = 'export VOLCENGINE_ACCESS_KEY=""\n' +
    'export VOLCENGINE_SECRET_KEY=""\n' +
    'export VOLCENGINE_SESSION_TOKEN=""';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function ui() { return window.EngineeringUi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function unquote(raw) {
    var v = String(raw == null ? '' : raw).trim();
    if (v.length >= 2) {
      var first = v.charAt(0);
      var last = v.charAt(v.length - 1);
      if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
        v = v.slice(1, -1);
      }
    }
    return v;
  }

  /** 行级格式匹配：export KEY="value"、export KEY='value'、KEY=value */
  function parseExportText(text) {
    var map = {};
    var order = [];
    var skipped = 0;
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var raw = line.trim();
      if (!raw) return;
      if (raw.charAt(0) === '#') { skipped += 1; return; }
      var m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
      if (!m) { skipped += 1; return; }
      var key = m[1];
      var value = unquote(m[2]);
      if (!value) { skipped += 1; return; }
      if (!map[key]) order.push(key);
      map[key] = { kind: 'var', key: key, value: value, classification: 'secret' };
    });
    return { items: order.map(function (k) { return map[k]; }), skipped: skipped };
  }

  function open(onDone) {
    var body = '<div class="rdv-gsec-import">' +
      '<p class="rdv-muted rdv-gsec-import-tip">' + esc(t('rdv.sec.importDesc')) + '</p>' +
      '<textarea id="rdvGsImportText" class="rdv-input rdv-gsec-import-text" rows="8" spellcheck="false" placeholder="' +
        esc(SAMPLE) + '"></textarea>' +
      '<p class="rdv-muted rdv-gsec-import-tip">' + esc(t('rdv.sec.importHint')) + '</p>' +
    '</div>';

    ui().modal({
      title: t('rdv.sec.importTitle'), body: body, wide: true,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.sec.importSave'), primary: true, onClick: async function (close, overlay, btn) {
          var textarea = overlay.querySelector('#rdvGsImportText');
          var parsed = parseExportText(textarea ? textarea.value : '');
          if (!parsed.items.length) {
            ui().toast(t('rdv.sec.importEmpty'), 'error');
            return;
          }
          btn.disabled = true;
          try {
            var res = await window.EngineeringApi.secrets.import({
              projectId: SHARED_PROJECT_ID,
              projectName: t('rdv.sec.sharedName'),
              environment: SHARED_ENVIRONMENT,
              overwrite: true,
              source: 'manual',
              items: parsed.items,
            });
            close();
            ui().toast(t('rdv.sec.importDone', { n: res.imported.length, m: parsed.skipped }));
            if (typeof onDone === 'function') onDone();
          } catch (e) {
            btn.disabled = false;
            ui().toast(ui().errorText(e), 'error');
          }
        } }
      ]
    });
  }

  window.GlobalSecretsImport = { open: open, parseExportText: parseExportText };
})();
