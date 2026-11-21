'use strict';

/**
 * PetStateBus —— 桌面宠物「小忆」状态总线
 *
 * 职责（只聚合、不改业务）：
 *  - 聚合主进程各业务挂点（dsh / ASR / 番茄钟 / 任务 / 记事本 / 提醒）为宠物状态；
 *  - 持续态（base）裁决：drag > asking(等待授权) > error(出错) > connecting(启动握手)
 *    > subagent(子代理) > focus(番茄钟) > working(工具执行) > speaking(输出回答)
 *    > thinking(dsh推理/转写) > idle；
 *  - 瞬时态（notify / happy）短暂覆盖持续态，结束后由渲染层回落到最新 base；
 *  - 同类瞬时态合并计数（连续 3 条提醒只播一次，气泡显示计数）；
 *  - 按 settings 中的提醒开关（pet.alert.*）做门控。
 *
 * 睡眠（sleep）是宠物本地状态，由渲染层根据自身空闲计时处理，不在本总线。
 */

const { EventEmitter } = require('events');

const FLASH_DURATION = {
  notify: 3000,
  happy: 2500,
};

// 瞬时事件 → 对应设置项（缺省全开）；'note-save'/'voice-save' 为核心反馈，不受开关影响
const ALERT_SETTING_KEY = {
  'task-add': 'pet.alert.taskAdd',
  'task-done': 'pet.alert.taskDone',
  'reminder': 'pet.alert.reminder',
  'note-auto': 'pet.alert.autoNote',
  'pomodoro-complete': 'pet.alert.pomodoro',
  'doubao-task-done': 'pet.alert.doubaoTaskDone',
  'trae-task-done': 'pet.alert.traeTaskDone',
};

class PetStateBus extends EventEmitter {
  constructor({ getSetting } = {}) {
    super();
    this._getSetting = typeof getSetting === 'function' ? getSetting : () => undefined;
    /** @type {Set<string>} thinking 来源（dsh / asr），多源互不干扰 */
    this._thinkingSources = new Set();
    this._focus = false;
    this._dragging = false;
    // ── dsh 运行时细分持续态（由 main.js 的 dsh 事件映射）──
    this._connecting = false; // 子进程启动 / initialize 握手
    this._working = false;    // tool/call → tool/result：正在调用工具
    this._speaking = false;   // text-delta：正在流式输出回答
    this._asking = false;     // 权限请求阻塞，等待用户授权（最高业务优先）
    this._error = false;      // turn error / 额度用尽 / 管道断裂 / 子进程退出
    this._subagent = false;   // subagent.started → finished：子代理运行中
    /** @type {{type:string, kind:string, bubble:string, count:number, timer:NodeJS.Timeout}|null} */
    this._flash = null;
  }

  alertEnabled(kind) {
    if (this._getSetting('pet.alert.enabled') === false) return false;
    const key = ALERT_SETTING_KEY[kind];
    if (!key) return true; // 无开关项（核心反馈）恒开
    return this._getSetting(key) !== false;
  }

  /** dsh 会话 / ASR 转写：思考态（多来源计数，全部结束才回落） */
  setThinking(active, source = 'dsh') {
    const before = this._thinkingSources.size;
    if (active) this._thinkingSources.add(source);
    else this._thinkingSources.delete(source);
    // 幂等：来源集合实际未变（如流式 chunk 反复调用）不重发，避免渲染层抖动
    if (this._thinkingSources.size !== before) this._emitChange();
  }

  // ─── dsh 运行时细分状态（setter 全部幂等，值不变不发事件）───
  setConnecting(active) { this._setFlag('_connecting', active); }
  setWorking(active) { this._setFlag('_working', active); }
  setSpeaking(active) { this._setFlag('_speaking', active); }
  setAsking(active) { this._setFlag('_asking', active); }
  setError(active) { this._setFlag('_error', active); }
  setSubagent(active) { this._setFlag('_subagent', active); }

  /** 统一设置布尔状态：值不变则不发事件 */
  _setFlag(field, val) {
    const v = !!val;
    if (this[field] === v) return;
    this[field] = v;
    this._emitChange();
  }

  /**
   * 复位 dsh 一轮对话的全部运行时状态（连接 / 工具 / 输出 / 授权 / 子代理 / 错误）。
   * 新一轮对话开始时调用，确保上一轮残留状态（尤其 error）不会带到下一轮；
   * thinking 由 setThinking 单独管理，不在这里处理。
   */
  resetDsh() {
    this._connecting = false;
    this._working = false;
    this._speaking = false;
    this._asking = false;
    this._subagent = false;
    this._error = false;
    this._emitChange();
  }

  /** 番茄钟专注态 */
  setFocus(active) {
    this._focus = !!active;
    this._emitChange();
  }

  /** 拖拽态（持续态最高优先级） */
  setDragging(active) {
    this._dragging = !!active;
    this._emitChange();
  }

  /** 提醒（举爪铃铛，3s） */
  notify(kind, bubble) {
    if (!this.alertEnabled(kind)) return;
    this._triggerFlash('notify', kind, bubble);
  }

  /** 开心（举爪欢呼，2.5s） */
  happy(kind, bubble) {
    if (kind && !this.alertEnabled(kind)) return;
    this._triggerFlash('happy', kind, bubble);
  }

  // 注意：方法名不可与构造函数中的状态字段 this._flash 重名，否则会被实例属性遮蔽
  // （历史上曾因两者都叫 _flash 导致 "this._flash is not a function"，
  //  未捕获异常经 IPC 冒泡触发 Electron showErrorBox 原生模态，卡死整个主进程）
  _triggerFlash(type, kind, bubble) {
    const text = bubble || '';
    if (this._flash && this._flash.type === type) {
      // 同类瞬时态合并：刷新计时、计数 +1，气泡不重复弹
      this._flash.count += 1;
      this._flash.bubble = this._flash.count > 1 ? `${text}（${this._flash.count}）` : text;
      clearTimeout(this._flash.timer);
    } else {
      if (this._flash) clearTimeout(this._flash.timer);
      this._flash = { type, kind, bubble: text, count: 1, timer: null };
    }
    this._emitChange();
    this._flash.timer = setTimeout(() => {
      this._flash = null;
      this._emitChange();
    }, FLASH_DURATION[type] || 2500);
    // 不阻止进程退出
    if (this._flash.timer.unref) this._flash.timer.unref();
  }

  getBaseState() {
    // 持续态优先级（高 → 低）：
    // 拖拽 > 等待授权 > 出错 > 连接中 > 番茄钟专注 > 子代理 > 工具执行 > 输出回答 > 推理 > 空闲
    // asking/error/connecting 是强交互或连接关键反馈，必须压过番茄钟；
    // focus（番茄钟）压过 subagent/working/speaking/thinking 等普通后台 dsh 活动，专注时不被打扰；
    // working/speaking/thinking 是同一轮内互斥的子阶段，数字优先级仅在事件交错时兜底。
    if (this._dragging) return 'drag';
    if (this._asking) return 'asking';
    if (this._error) return 'error';
    if (this._connecting) return 'connecting';
    if (this._focus) return 'focus';
    if (this._subagent) return 'subagent';
    if (this._working) return 'working';
    if (this._speaking) return 'speaking';
    if (this._thinkingSources.size > 0) return 'thinking';
    return 'idle';
  }

  snapshot() {
    return {
      base: this.getBaseState(),
      flash: this._flash
        ? { type: this._flash.type, kind: this._flash.kind, bubble: this._flash.bubble, count: this._flash.count }
        : null,
    };
  }

  _emitChange() {
    this.emit('change', this.snapshot());
  }
}

module.exports = { PetStateBus };
