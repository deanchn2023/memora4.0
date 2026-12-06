// ============================================================
// engineeringModals.js — 研发库弹窗：注册工程 / memora CLI 速查
// 由 engineeringView 委托调用，保持模块壳精简。
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }

  function field(id, label, ph, value) {
    return '<label class="rdv-field"><span>' + ui().esc(label) + '</span>' +
      '<input id="' + id + '" type="text" placeholder="' + ui().esc(ph || '') + '" value="' + ui().esc(value || '') + '"></label>';
  }

  function baseName(p) {
    var parts = String(p || '').split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function openProjectModal(view) {
    var pickedPaths = [];
    var body = '<div class="rdv-form-grid">' +
      '<div class="rdv-field rdv-field-wide"><span>' + ui().esc(t('rdv.project.path')) + '</span>' +
        '<div class="rdv-path-row">' +
          '<input id="rdvProjPath" type="text" placeholder="' + ui().esc(t('rdv.project.pathPh')) + '">' +
          '<button type="button" class="rdv-btn" id="rdvPickFolder">' + ui().esc(t('rdv.project.pick')) + '</button>' +
        '</div>' +
        '<div class="rdv-picked-list hidden" id="rdvPickedList"></div>' +
      '</div>' +
      field('rdvProjName', t('rdv.project.name'), t('rdv.project.namePh')) +
      field('rdvProjGit', t('rdv.project.git'), t('rdv.project.gitPh')) +
      field('rdvProjBranch', t('rdv.project.branch'), t('rdv.project.branchPh'), 'main') +
      '<label class="rdv-field"><span>' + ui().esc(t('rdv.project.mode')) + '</span>' +
        '<select id="rdvScanMode">' +
          '<option value="auto">' + ui().esc(t('rdv.project.modeAuto')) + '</option>' +
          '<option value="single">' + ui().esc(t('rdv.project.modeSingle')) + '</option>' +
          '<option value="workspace">' + ui().esc(t('rdv.project.modeWorkspace')) + '</option>' +
        '</select></label>' +
    '</div>' +
    '<p class="rdv-hint">' + ui().esc(t('rdv.project.scanHint')) + '</p>' +
    '<p class="rdv-hint">' + ui().esc(t('rdv.project.modeHint')) + '</p>' +
    '<p class="rdv-hint hidden" id="rdvMultiHint">' + ui().esc(t('rdv.project.multiModeHint')) + '</p>' +
    '<label class="rdv-check"><input type="checkbox" id="rdvScanEnv" checked><span>' + ui().esc(t('rdv.project.scanEnv')) + '</span></label>';

    var m = ui().modal({
      title: t('rdv.addProject'),
      body: body,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.save'), primary: true, onClick: async function (close, overlay, btn) {
          var importEnv = !!overlay.querySelector('#rdvScanEnv').checked;
          var mode = overlay.querySelector('#rdvScanMode').value || 'auto';
          var original = btn.textContent;
          var typedPath = overlay.querySelector('#rdvProjPath').value.trim();
          var selected = (pickedPaths.length ? pickedPaths.slice() : (typedPath ? [typedPath] : []))
            .filter(function (p, i, arr) { return p && arr.indexOf(p) === i; });
          if (!selected.length) { ui().toast(t('rdv.project.noFolder'), 'error'); return; }
          btn.disabled = true;
          btn.textContent = t('rdv.project.scanning');

          /* 多选：每个文件夹各自注册为一个独立工程 */
          if (selected.length > 1) {
            var projects = [];
            var totals = { docs: 0, files: 0, envs: 0, locked: 0, envFailed: 0 };
            var failed = 0;
            for (var si = 0; si < selected.length; si += 1) {
              try {
                var one = await api().projects.scan({
                  rootPath: selected[si], name: baseName(selected[si]),
                  mode: 'single', importEnv: importEnv, source: 'manual'
                });
                projects.push(one.project);
                totals.docs += one.docs.imported;
                totals.files += one.code.files;
                totals.envs += one.env.profiles.length;
                totals.locked += one.env.locked ? one.env.skippedFiles : 0;
                totals.envFailed += one.env.failed || 0;
              } catch (_) { failed += 1; }
            }
            close();
            ui().toast(t('rdv.project.scanMultiDone', {
              n: projects.length, docs: totals.docs, files: totals.files, envs: totals.envs
            }));
            if (failed) ui().toast(t('rdv.project.scanMultiPartial', { n: failed }), 'error');
            if (totals.locked) ui().toast(t('rdv.project.scanLocked', { n: totals.locked }), 'error');
            if (totals.envFailed) ui().toast(t('rdv.project.scanEnvFailed', { n: totals.envFailed }), 'error');
            if (view) {
              await view.refresh();
              if (projects[0] && typeof view.selectProject === 'function') view.selectProject(projects[0].id);
            }
            return;
          }

          var rootPath = selected[0];
          var name = overlay.querySelector('#rdvProjName').value.trim() || baseName(rootPath);
          var gitRemote = overlay.querySelector('#rdvProjGit').value.trim();
          var defaultBranch = overlay.querySelector('#rdvProjBranch').value.trim() || 'main';
          try {
            var res = await api().projects.scan({
              rootPath: rootPath, name: name, gitRemote: gitRemote,
              defaultBranch: defaultBranch, importEnv: importEnv,
              mode: mode, source: 'manual'
            });
            close();
            if (res.workspace) {
              ui().toast(t('rdv.project.scanWorkspaceDone', {
                count: res.projects.length, docs: res.totals.docs,
                files: res.totals.codeFiles, envs: res.totals.envProfiles
              }));
              if (res.archivedParent) ui().toast(t('rdv.project.parentArchived'));
              if (res.totals.lockedFiles) ui().toast(t('rdv.project.scanLocked', { n: res.totals.lockedFiles }), 'error');
              if (res.totals.envFailed) ui().toast(t('rdv.project.scanEnvFailed', { n: res.totals.envFailed }), 'error');
              if (res.totals.secretBlocked) ui().toast(t('rdv.project.scanSecretSkipped', { n: res.totals.secretBlocked }), 'error');
              if (view) {
                await view.refresh();
                var first = res.projects.find(function (p) { return p && p.project; });
                if (first && typeof view.selectProject === 'function') view.selectProject(first.project.id);
              }
              return;
            }
            ui().toast(t('rdv.project.scanDone', {
              name: res.project.name, docs: res.docs.imported, files: res.code.files, envs: res.env.profiles.length
            }));
            if (res.existing) ui().toast(t('rdv.project.scanExisting'));
            if (res.env && res.env.locked) ui().toast(t('rdv.project.scanLocked', { n: res.env.skippedFiles }), 'error');
            if (res.env && res.env.failed) ui().toast(t('rdv.project.scanEnvFailed', { n: res.env.failed }), 'error');
            if (res.docs && res.docs.secretBlocked) ui().toast(t('rdv.project.scanSecretSkipped', { n: res.docs.secretBlocked }), 'error');
            if (view) {
              await view.refresh();
              if (typeof view.selectProject === 'function') view.selectProject(res.project.id);
            }
          } catch (e) {
            btn.disabled = false;
            btn.textContent = original;
            ui().toast(ui().errorText(e), 'error');
          }
        } }
      ]
    });

    var pick = m.el.querySelector('#rdvPickFolder');
    var pathInput = m.el.querySelector('#rdvProjPath');
    var nameInput = m.el.querySelector('#rdvProjName');
    var gitInput = m.el.querySelector('#rdvProjGit');
    var branchInput = m.el.querySelector('#rdvProjBranch');
    var modeSelect = m.el.querySelector('#rdvScanMode');
    var pickedList = m.el.querySelector('#rdvPickedList');
    var multiHint = m.el.querySelector('#rdvMultiHint');

    function renderPicked() {
      var multi = pickedPaths.length > 1;
      pickedList.classList.toggle('hidden', !multi);
      multiHint.classList.toggle('hidden', !multi);
      pathInput.readOnly = multi;
      nameInput.disabled = multi;
      gitInput.disabled = multi;
      branchInput.disabled = multi;
      modeSelect.disabled = multi;
      if (multi) {
        pathInput.value = '';
        pathInput.placeholder = t('rdv.project.pickedCount', { n: pickedPaths.length });
        nameInput.value = '';
        nameInput.placeholder = t('rdv.project.multiNameHint');
        pickedList.innerHTML = '<div class="rdv-picked-title">' + ui().esc(t('rdv.project.pickedCount', { n: pickedPaths.length })) + '</div>' +
          pickedPaths.map(function (p) {
            return '<div class="rdv-picked-item"><strong>' + ui().esc(baseName(p)) + '</strong><span>' + ui().esc(p) + '</span></div>';
          }).join('');
        return;
      }
      pickedList.innerHTML = '';
      pathInput.placeholder = t('rdv.project.pathPh');
      nameInput.placeholder = t('rdv.project.namePh');
      if (pickedPaths.length === 1) {
        pathInput.value = pickedPaths[0];
        if (!nameInput.value.trim()) nameInput.value = baseName(pickedPaths[0]);
      }
    }

    if (pathInput) {
      pathInput.addEventListener('input', function () {
        if (!pickedPaths.length) return;
        pickedPaths = [];
        renderPicked();
      });
    }

    if (pick) {
      pick.addEventListener('click', async function () {
        pick.disabled = true;
        try {
          var picked = await api().projects.pickFolder();
          var paths = picked && picked.paths && picked.paths.length ? picked.paths : (picked && picked.path ? [picked.path] : []);
          if (!paths.length) return;
          pickedPaths = paths.filter(function (p, i, arr) { return p && arr.indexOf(p) === i; });
          renderPicked();
        } catch (e) {
          ui().toast(ui().errorText(e), 'error');
        } finally {
          pick.disabled = false;
        }
      });
    }
  }

  function openSkillHelp() {
    var body = '<p class="rdv-muted">' + ui().esc(t('rdv.skill.desc')) + '</p>' +
      '<pre class="rdv-code">memora project list\n' +
      'memora project add --path . --name Memora\n' +
      'memora release context --project . --env prod --out .memora/release.env\n' +
      'memora release record --project . --env prod --version v1.2.3 --status succeeded\n' +
      'memora doc import --project . --type design ./docs/design/foo.md\n' +
      'memora code search --project . "releaseContext" --json</pre>';
    ui().modal({
      title: t('rdv.skill.title'),
      body: body,
      actions: [{ label: t('rdv.close'), primary: true, onClick: function (close) { close(); } }]
    });
  }

  window.EngineeringModals = { openProjectModal: openProjectModal, openSkillHelp: openSkillHelp };
})();
