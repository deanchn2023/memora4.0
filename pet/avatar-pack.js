'use strict';

/**
 * PetAvatarPack —— 形象包贴图解析（渲染层）
 *
 * 形象素材目录为 assets/<dir>/，文件命名 pet-<state>.png。
 * 某张贴图缺失时按「同形象 idle → 内置默认贴图」回退，
 * 避免出现破图，也避免豆姐的脸配上橘猫的眼神图。
 * 只负责路径解析与预探测，不参与状态判断。
 */
(function () {
  const PROBE_TIMEOUT = 1500;

  function probe(src) {
    return new Promise((resolve) => {
      const img = new Image();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        img.onload = img.onerror = null;
        resolve(ok);
      };
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      setTimeout(() => finish(false), PROBE_TIMEOUT);
      img.src = src;
    });
  }

  /**
   * @param {object} opts
   * @param {string[]} opts.states 状态名（不含 look / grab）
   * @param {string[]} opts.looks  观望方向
   */
  function create(opts) {
    const states = (opts && opts.states) || [];
    const looks = (opts && opts.looks) || [];
    const idleFile = 'pet-idle.png';
    const files = states.map((s) => `pet-${s}.png`)
      .concat(looks.map((d) => `pet-look-${d}.png`), ['pet-grab.png']);

    let dir = '';
    let resolved = {};
    let token = 0;
    let onChange = null;

    const fallbackSrc = (file) => `assets/${file}`;

    function baseline() {
      resolved = {};
      for (const file of files) resolved[file] = fallbackSrc(file);
    }

    function candidates(file) {
      const list = [`assets/${dir}/${file}`];
      // 非 idle 贴图缺失时先回退到同形象的 idle，避免不同形象混搭
      if (file !== idleFile) list.push(`assets/${dir}/${idleFile}`);
      list.push(fallbackSrc(file));
      return list;
    }

    async function resolveDir() {
      const mine = ++token;
      // 探测同时完成预加载，后续切换状态直接命中浏览器缓存
      const entries = await Promise.all(files.map(async (file) => {
        for (const src of candidates(file)) {
          if (await probe(src)) return [file, src];
        }
        return [file, fallbackSrc(file)];
      }));
      if (mine !== token) return; // 探测期间形象又变了，丢弃旧结果
      resolved = {};
      for (const [file, src] of entries) resolved[file] = src;
      const cb = onChange;
      onChange = null;
      if (cb) cb();
    }

    function setAvatar(nextDir, cb) {
      const next = typeof nextDir === 'string' ? nextDir.trim() : '';
      if (next === dir) return;
      dir = next;
      token += 1; // 作废仍在进行的探测
      if (!dir) {
        baseline();
        if (typeof cb === 'function') cb();
        return;
      }
      onChange = typeof cb === 'function' ? cb : null;
      resolveDir();
    }

    baseline();

    return {
      setAvatar,
      stateSrc: (state) => resolved[`pet-${state}.png`] || fallbackSrc(`pet-${state}.png`),
      lookSrc: (d) => resolved[`pet-look-${d}.png`] || fallbackSrc(`pet-look-${d}.png`),
      grabSrc: () => resolved['pet-grab.png'] || fallbackSrc('pet-grab.png'),
      dir: () => dir,
    };
  }

  window.PetAvatarPack = { create };
})();
