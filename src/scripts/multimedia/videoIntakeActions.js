/**
 * 视频素材两种处理方式中的「添加到需求中」
 *
 * 只把未解析的素材/链接标记为 attached（已加入需求），不做解析；
 * 真正的解析推迟到下一步生成时由 videoIntake.generate 调用。
 */
(function () {
  'use strict';

  function sourceOf(project) {
    return project && project.source && typeof project.source === 'object' ? project.source : {};
  }

  function hasDeferred(project) {
    const source = sourceOf(project);
    const materials = Array.isArray(source.materials) ? source.materials : [];
    const links = Array.isArray(source.links) ? source.links : [];
    return materials.some((item) => item && item.status === 'attached')
      || links.some((item) => item && item.status === 'attached');
  }

  function attachSource(project) {
    const source = Object.assign({}, sourceOf(project));
    const mark = (item) => (item && item.status !== 'parsed'
      ? Object.assign({}, item, { status: 'attached', error: '' })
      : item);
    source.materials = (Array.isArray(source.materials) ? source.materials : []).map(mark);
    source.links = (Array.isArray(source.links) ? source.links : []).map(mark);
    return source;
  }

  async function attach(ctx) {
    if (!ctx || ctx.isWorking()) return;
    const project = ctx.getProject();
    if (!project) return;
    ctx.setWorking(true);
    ctx.setBusy(true);
    ctx.repaint();
    try {
      const ok = await ctx.saveSource(attachSource(project));
      if (ok) ctx.toast(ctx.t('video.materials.attachedToast'), 'success');
    } finally {
      ctx.setWorking(false);
      ctx.setBusy(false);
      ctx.repaint();
    }
  }

  function bind(container, ctx) {
    if (!container || container.dataset.viActionsBound === '1') return;
    container.dataset.viActionsBound = '1';
    container.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('[data-vim-attach]');
      if (!btn) return;
      e.preventDefault();
      attach(ctx);
    });
  }

  window.VideoIntakeActions = { hasDeferred, attachSource, attach, bind };
})();
