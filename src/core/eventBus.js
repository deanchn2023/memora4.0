// ============================================================
// EventBus - 轻量级全局事件总线
// 用于替代模块间直接引用 / 内联耦合，支持 on / once / off / emit
// 纯 <script> 加载，挂载到 window.EventBus
// ============================================================
(function (global) {
  'use strict';

  const EventBus = {
    // eventName → Set<{ fn, once, ctx }>
    _channels: Object.create(null),

    /** 订阅事件；返回取消订阅函数（便于链式/作用域清理） */
    on(event, fn, ctx) {
      if (typeof event !== 'string' || typeof fn !== 'function') return () => {};
      (this._channels[event] || (this._channels[event] = new Set())).add({ fn, once: false, ctx });
      return () => this.off(event, fn, ctx);
    },

    /** 仅订阅一次 */
    once(event, fn, ctx) {
      if (typeof event !== 'string' || typeof fn !== 'function') return () => {};
      (this._channels[event] || (this._channels[event] = new Set())).add({ fn, once: true, ctx });
      return () => this.off(event, fn, ctx);
    },

    /** 取消订阅：传 fn 取消特定订阅；只传 event 取消该事件全部；都不传清空全部 */
    off(event, fn, ctx) {
      if (event === undefined) {
        this._channels = Object.create(null);
        return this;
      }
      const channel = this._channels[event];
      if (!channel) return this;
      if (fn === undefined) {
        delete this._channels[event];
        return this;
      }
      for (const sub of channel) {
        if (sub.fn === fn && (ctx === undefined || sub.ctx === ctx)) channel.delete(sub);
      }
      if (channel.size === 0) delete this._channels[event];
      return this;
    },

    /** 触发事件；异常隔离，避免一个监听器报错影响其它监听器 */
    emit(event, ...args) {
      const channel = this._channels[event];
      if (!channel || channel.size === 0) return false;
      // 复制一份，允许回调中增删订阅
      const snapshot = Array.from(channel);
      for (const sub of snapshot) {
        if (sub.once) channel.delete(sub);
        try {
          sub.fn.apply(sub.ctx, args);
        } catch (err) {
          console.error(`[EventBus] listener error on "${event}":`, err);
        }
      }
      return true;
    },

    /** 调试用：当前已注册事件名 */
    events() {
      return Object.keys(this._channels);
    }
  };

  global.EventBus = EventBus;
})(typeof window !== 'undefined' ? window : this);
