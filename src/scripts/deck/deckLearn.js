/**
 * 持续学习：结果反馈区卡片（目标样本、轮次、已学到/未学到、人工补充指导）。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  const ui = {
    jobId: '',
    targetPath: '',
    targetName: '',
    targetVersion: '',
    skillName: '',
    maxRounds: 3,
    targetScore: 95,
    guidance: '',
    autoContinue: false,
    busy: false,
    forceForm: false
  };
  let getStateRef = null;
  let ctxRef = null;
  let bound = false;
  let skillsRefreshedJobId = '';

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function errText(code) {
    if (!code) return t('deck.err.FAILED');
    const key = 'deck.err.' + code;
    const text = t(key);
    return text === key ? String(code) : text;
  }

  function sync(job) {
    if (ui.jobId === job.id) return;
    ui.jobId = job.id;
    ui.targetPath = '';
    ui.targetName = '';
    ui.targetVersion = '';
    ui.skillName = job.skill || '';
    ui.maxRounds = 3;
    ui.targetScore = 95;
    ui.guidance = '';
    ui.autoContinue = false;
    ui.busy = false;
    ui.forceForm = false;
  }

  function rerender() {
    if (ctxRef && ctxRef.rerenderResult) ctxRef.rerenderResult();
  }

  function applyJob(job) {
    if (job && ctxRef && ctxRef.applyJob) ctxRef.applyJob(job);
  }

  function refreshSkills() {
    try { window.DeckApi.listSkills(true); } catch (_) { /* ignore */ }
  }

  function roundChips(learning) {
    const history = Array.isArray(learning.history) ? learning.history : [];
    if (!history.length) return '';
    return '<div class="deck-learn-rounds">' + history.map((h) => (
      '<span class="deck-learn-round' + (Number(h.round) === Number(learning.bestRound) ? ' is-best' : '') + '">' +
        'R' + esc(String(h.round)) + ' · ' + esc(String(h.overall)) +
        (h.unified ? ' ✓' : '') +
      '</span>'
    )).join('') + '</div>';
  }

  function listBlock(title, items, cls) {
    const list = Array.isArray(items) ? items : [];
    return (
      '<div class="deck-learn-list ' + cls + '">' +
        '<b>' + esc(title) + '</b>' +
        (list.length
          ? '<ul>' + list.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>'
          : '<p class="deck-learn-empty">' + esc(t('deck.learn.none')) + '</p>') +
      '</div>'
    );
  }

  function form(job, versions) {
    const options = ['<option value="">' + esc(t('deck.learn.versionNone')) + '</option>']
      .concat(versions.map((v) => '<option value="' + esc(v) + '"' + (ui.targetVersion === v ? ' selected' : '') + '>' + esc(v) + '</option>'));
    const targetText = ui.targetName || (ui.targetVersion ? ui.targetVersion : '');
    return (
      '<div class="deck-learn-form">' +
        '<div class="deck-learn-row">' +
          '<span class="deck-learn-label">' + esc(t('deck.learn.target')) + '</span>' +
          '<button type="button" class="deck-btn ghost" data-deck-learn-pick="1">' + esc(t('deck.learn.pick')) + '</button>' +
          '<select class="deck-select deck-learn-version" data-deck-learn-version="1">' + options.join('') + '</select>' +
          '<span class="deck-learn-file">' + esc(targetText || t('deck.learn.targetNone')) + '</span>' +
        '</div>' +
        '<div class="deck-learn-row">' +
          '<span class="deck-learn-label">' + esc(t('deck.learn.skill')) + '</span>' +
          '<input type="text" class="deck-input deck-learn-skill" data-deck-learn-skill="1" value="' + esc(ui.skillName || '') +
            '" placeholder="' + esc(t('deck.learn.skillPh')) + '">' +
        '</div>' +
        '<div class="deck-learn-row">' +
          '<span class="deck-learn-label">' + esc(t('deck.learn.rounds')) + '</span>' +
          '<input type="number" class="deck-input deck-learn-num" min="1" max="10" data-deck-learn-rounds="1" value="' + esc(String(ui.maxRounds)) + '">' +
          '<span class="deck-learn-label">' + esc(t('deck.learn.score')) + '</span>' +
          '<input type="number" class="deck-input deck-learn-num" min="60" max="100" data-deck-learn-score="1" value="' + esc(String(ui.targetScore)) + '">' +
        '</div>' +
        '<div class="deck-learn-actions">' +
          '<button type="button" class="deck-btn primary" data-deck-learn-start="1"' + (ui.busy ? ' disabled' : '') + '>' +
            esc(t('deck.learn.start')) + '</button>' +
          '<span class="deck-learn-hint">' + esc(t('deck.learn.hint')) + '</span>' +
        '</div>' +
      '</div>'
    );
  }

  function running(job) {
    const learning = job.learning || {};
    const history = Array.isArray(learning.history) ? learning.history : [];
    const last = history[history.length - 1];
    return (
      '<div class="deck-learn-status">' +
        '<div class="deck-learn-status-head">' +
          '<b>' + esc(t('deck.learn.running', { n: String(learning.round || history.length + 1), max: String(learning.maxRounds || 3) })) + '</b>' +
          '<span>' + esc(job.message || '') + '</span>' +
        '</div>' +
        roundChips(learning) +
        (last ? '<div class="deck-learn-last"><span>' + esc(t('deck.learn.lastScore')) + '：' + esc(String(last.overall)) + '</span></div>' : '') +
        '<div class="deck-learn-actions">' +
          '<button type="button" class="deck-btn ghost" data-deck-learn-log="' + esc(job.id) + '">' + esc(t('deck.learn.log')) + '</button>' +
          '<button type="button" class="deck-btn ghost danger" data-deck-learn-cancel="1">' + esc(t('deck.learn.cancel')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function waiting(job) {
    const learning = job.learning || {};
    const history = Array.isArray(learning.history) ? learning.history : [];
    const last = history[history.length - 1] || {};
    return (
      '<div class="deck-learn-waiting">' +
        '<div class="deck-learn-status-head">' +
          '<b>' + esc(t('deck.learn.waitTitle', { n: String(last.round || history.length) })) + '</b>' +
          '<span>' + esc(t('deck.learn.waitScore', { score: String(last.overall || 0), target: String(learning.targetScore || 95) })) + '</span>' +
        '</div>' +
        roundChips(learning) +
        '<div class="deck-learn-grid">' +
          listBlock(t('deck.learn.learned'), last.learned, 'is-ok') +
          listBlock(t('deck.learn.notLearned'), last.notLearned, 'is-gap') +
        '</div>' +
        '<label class="deck-learn-guidance">' +
          '<span>' + esc(t('deck.learn.guidance')) + '</span>' +
          '<textarea class="deck-textarea" rows="2" data-deck-learn-guidance="1" placeholder="' +
            esc(t('deck.learn.guidancePh')) + '">' + esc(ui.guidance || '') + '</textarea>' +
        '</label>' +
        '<label class="deck-learn-check">' +
          '<input type="checkbox" data-deck-learn-auto="1"' + (ui.autoContinue ? ' checked' : '') + '>' +
          '<span>' + esc(t('deck.learn.autoNext')) + '</span>' +
        '</label>' +
        '<div class="deck-learn-actions">' +
          '<button type="button" class="deck-btn primary" data-deck-learn-continue="1">' +
            esc(t('deck.learn.continue')) + '</button>' +
          '<button type="button" class="deck-btn ghost" data-deck-learn-stop="1">' + esc(t('deck.learn.stop')) + '</button>' +
          '<button type="button" class="deck-btn ghost" data-deck-learn-log="' + esc(job.id) + '">' + esc(t('deck.learn.log')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function summary(job) {
    const learning = job.learning || {};
    const status = learning.status;
    const ok = status === 'unified';
    const history = Array.isArray(learning.history) ? learning.history : [];
    const last = history[history.length - 1] || {};
    const title = ok
      ? t('deck.learn.done', { round: String(learning.bestRound || 0), score: String(learning.bestOverall || 0) })
      : (status === 'stopped' ? t('deck.learn.stopped') : t('deck.learn.failed'));
    const skillLine = learning.skillName
      ? (learning.skillWrite === 'failed'
        ? t('deck.learn.skillFail', { name: learning.skillName })
        : t('deck.learn.skillOk', { name: learning.skillName }))
      : t('deck.learn.noSkill');
    return (
      '<div class="deck-learn-summary ' + (ok ? 'is-ok' : (status === 'stopped' ? 'is-idle' : 'is-gap')) + '">' +
        '<div class="deck-learn-status-head"><b>' + esc(title) + '</b><span>' + esc(skillLine) + '</span></div>' +
        roundChips(learning) +
        (last.learned && last.learned.length ? listBlock(t('deck.learn.learned'), last.learned, 'is-ok') : '') +
        (last.notLearned && last.notLearned.length ? listBlock(t('deck.learn.notLearned'), last.notLearned, 'is-gap') : '') +
        '<div class="deck-learn-actions">' +
          '<button type="button" class="deck-btn ghost" data-deck-learn-again="1">' + esc(t('deck.learn.again')) + '</button>' +
          '<button type="button" class="deck-btn ghost" data-deck-learn-log="' + esc(job.id) + '">' + esc(t('deck.learn.log')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function render(job) {
    if (!job || job.type !== 'generate') return '';
    if (!job.learning && job.status !== 'done') return '';
    sync(job);
    const learning = job.learning;
    if (learning && learning.status === 'unified' && skillsRefreshedJobId !== job.id) {
      skillsRefreshedJobId = job.id;
      refreshSkills();
    }
    const versions = (Array.isArray(job.versions) ? job.versions : []).map((v) => `v${Number(v.rev)}`);
    let body = '';
    if (learning && learning.status === 'waiting') body = waiting(job);
    else if (learning && learning.status === 'running') body = running(job);
    else if (learning && ['unified', 'failed', 'stopped'].includes(learning.status) && !ui.forceForm) body = summary(job);
    else body = form(job, versions);
    return (
      '<div class="deck-learn" data-deck-learn="1">' +
        '<div class="deck-learn-head">' +
          '<span class="deck-learn-title">' + esc(t('deck.learn.title')) + '</span>' +
          '<span class="deck-learn-sub">' + esc(t('deck.learn.subtitle')) + '</span>' +
        '</div>' +
        body +
      '</div>'
    );
  }

  async function startLearning() {
    const state = getStateRef && getStateRef();
    const job = state && state.currentJob;
    if (!job) return;
    if (!ui.targetPath && !ui.targetVersion) {
      toast(t('deck.learn.needTarget'), 'error');
      return;
    }
    ui.busy = true;
    const r = await window.DeckApi.startLearning({
      jobId: job.id,
      targetPath: ui.targetPath,
      targetVersion: ui.targetVersion,
      maxRounds: ui.maxRounds,
      targetScore: ui.targetScore,
      skillName: ui.skillName
    });
    ui.busy = false;
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      rerender();
      return;
    }
    toast(t('deck.learn.started'), 'success');
    ui.forceForm = false;
    applyJob(r.job);
    rerender();
  }

  async function continueLearning() {
    const state = getStateRef && getStateRef();
    const job = state && state.currentJob;
    if (!job) return;
    const r = await window.DeckApi.continueLearning({
      jobId: job.id,
      guidance: ui.guidance,
      autoContinue: ui.autoContinue
    });
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      return;
    }
    ui.guidance = '';
    applyJob(r.job);
    rerender();
  }

  async function stopLearning() {
    const state = getStateRef && getStateRef();
    const job = state && state.currentJob;
    if (!job) return;
    const r = await window.DeckApi.stopLearning(job.id);
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      return;
    }
    toast(t('deck.learn.stoppedToast'), 'success');
    applyJob(r.job);
    rerender();
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;

    container.addEventListener('click', async (e) => {
      if (!e.target.closest('[data-deck-learn]')) return;
      if (e.target.closest('[data-deck-learn-pick]')) {
        const r = await window.DeckApi.pickLearningTarget();
        if (r && r.ok && !r.canceled) {
          ui.targetPath = r.path || '';
          ui.targetName = r.name || '';
          ui.targetVersion = '';
          rerender();
        } else if (r && !r.ok && r.error !== 'canceled') {
          toast(errText(r.error), 'error');
        }
        return;
      }
      if (e.target.closest('[data-deck-learn-start]')) {
        startLearning();
        return;
      }
      if (e.target.closest('[data-deck-learn-continue]')) {
        continueLearning();
        return;
      }
      if (e.target.closest('[data-deck-learn-stop]')) {
        stopLearning();
        return;
      }
      if (e.target.closest('[data-deck-learn-again]')) {
        const state = getStateRef && getStateRef();
        const job = state && state.currentJob;
        if (job && job.learning) {
          ui.forceForm = true;
          ui.targetPath = '';
          ui.targetName = '';
          ui.targetVersion = '';
          ui.skillName = job.learning.skillName || job.skill || '';
          ui.maxRounds = job.learning.maxRounds || 3;
          ui.targetScore = job.learning.targetScore || 95;
          rerender();
        }
        return;
      }
      if (e.target.closest('[data-deck-learn-log]')) {
        const state = getStateRef && getStateRef();
        const job = state && state.currentJob;
        if (job) {
          const r = await window.DeckApi.openLearningLog(job.id);
          if (!r || !r.ok) toast(errText(r && r.error), 'error');
        }
        return;
      }
      if (e.target.closest('[data-deck-learn-cancel]')) {
        const state = getStateRef && getStateRef();
        const job = state && state.currentJob;
        if (job) window.DeckApi.cancelJob(job.id);
        return;
      }
      if (e.target.closest('[data-deck-learn-refresh]')) {
        refreshSkills();
      }
    });

    container.addEventListener('change', (e) => {
      if (e.target.matches('[data-deck-learn-version]')) {
        ui.targetVersion = e.target.value;
        if (ui.targetVersion) {
          ui.targetPath = '';
          ui.targetName = ui.targetVersion;
        }
        rerender();
      } else if (e.target.matches('[data-deck-learn-auto]')) {
        ui.autoContinue = !!e.target.checked;
      } else if (e.target.matches('[data-deck-learn-rounds]')) {
        ui.maxRounds = Math.min(10, Math.max(1, Number(e.target.value) || 3));
      } else if (e.target.matches('[data-deck-learn-score]')) {
        ui.targetScore = Math.min(100, Math.max(60, Number(e.target.value) || 95));
      }
    });

    container.addEventListener('input', (e) => {
      if (e.target.matches('[data-deck-learn-guidance]')) ui.guidance = e.target.value;
      else if (e.target.matches('[data-deck-learn-skill]')) ui.skillName = e.target.value;
    });
  }

  window.DeckLearn = { render, bind };
})();
