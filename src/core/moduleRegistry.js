// ============================================================
// ModuleRegistry - 轻量级模块注册器
// 模块通过 register(name, module) 注册；initAll() 统一初始化
// 约定：模块可定义 init() 生命周期方法（可选，支持异步）
// 纯 <script> 加载，挂载到 window.ModuleRegistry
// ============================================================
(function (global) {
  'use strict';

  const EventBus = global.EventBus;

  const ModuleRegistry = {
    // name → { module, initialized, order }
    _modules: new Map(),
    _initialized: false,

    /**
     * 注册模块
     * @param {string} name 唯一模块名
     * @param {object} module 模块对象，可含 init()/destroy()
     * @param {object} opts { order?: number, autoInit?: boolean }
     */
    register(name, module, opts = {}) {
      if (typeof name !== 'string' || !module) return module;
      if (this._modules.has(name)) {
        console.warn(`[ModuleRegistry] duplicate module: ${name}`);
      }
      this._modules.set(name, {
        module,
        initialized: false,
        order: typeof opts.order === 'number' ? opts.order : 100,
        autoInit: opts.autoInit !== false
      });
      return module;
    },

    has(name) {
      return this._modules.has(name);
    },

    get(name) {
      const entry = this._modules.get(name);
      return entry ? entry.module : null;
    },

    /** 初始化单个模块（幂等） */
    async init(name) {
      const entry = this._modules.get(name);
      if (!entry || entry.initialized) return entry ? entry.module : null;
      entry.initialized = true; // 先标记，避免 init 内重复递归
      if (typeof entry.module.init === 'function') {
        await entry.module.init();
      }
      if (EventBus) EventBus.emit('module:initialized', name);
      return entry.module;
    },

    /** 按 order 顺序初始化所有 autoInit 模块（幂等） */
    async initAll() {
      const entries = Array.from(this._modules.values())
        .filter(e => e.autoInit)
        .sort((a, b) => a.order - b.order);
      for (const entry of entries) {
        if (entry.initialized) continue;
        entry.initialized = true;
        if (typeof entry.module.init === 'function') {
          try {
            await entry.module.init();
          } catch (err) {
            console.error('[ModuleRegistry] init failed:', err);
          }
        }
        if (EventBus) EventBus.emit('module:initialized', this._nameOf(entry));
      }
      this._initialized = true;
      if (EventBus) EventBus.emit('modules:ready');
    },

    _nameOf(target) {
      for (const [name, entry] of this._modules) {
        if (entry === target) return name;
      }
      return null;
    },

    /** 销毁单个模块（若定义 destroy） */
    async destroy(name) {
      const entry = this._modules.get(name);
      if (!entry) return;
      if (typeof entry.module.destroy === 'function') {
        try {
          await entry.module.destroy();
        } catch (err) {
          console.error('[ModuleRegistry] destroy failed:', err);
        }
      }
      entry.initialized = false;
    },

    isReady() {
      return this._initialized;
    }
  };

  global.ModuleRegistry = ModuleRegistry;
})(typeof window !== 'undefined' ? window : this);
