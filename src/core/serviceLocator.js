// ============================================================
// ServiceLocator - 轻量服务定位器
// 用于注册/获取跨模块共享服务（如 vault 加密会话、数据访问）
// 纯 <script> 加载，挂载到 window.Services
// ============================================================
(function (global) {
  'use strict';

  const ServiceLocator = {
    _services: new Map(),

    /** 注册服务实例；若已存在则覆盖并告警 */
    register(name, instance) {
      if (typeof name !== 'string' || instance === undefined) return instance;
      if (this._services.has(name)) {
        console.warn(`[Services] service "${name}" overwritten`);
      }
      this._services.set(name, instance);
      return instance;
    },

    /** 获取服务；不存在返回 null（strict=true 时抛错） */
    get(name, strict = false) {
      const instance = this._services.get(name);
      if (!instance && strict) throw new Error(`[Services] service not found: ${name}`);
      return instance || null;
    },

    has(name) {
      return this._services.has(name);
    },

    /** 注销服务 */
    remove(name) {
      this._services.delete(name);
    },

    /** 清空（调试用） */
    clear() {
      this._services.clear();
    }
  };

  global.Services = ServiceLocator;
})(typeof window !== 'undefined' ? window : this);
