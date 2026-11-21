/**
 * 剪贴板调度引擎 (ClipboardScheduler)
 * - 整合暂存器、频率控制器、状态检测器
 * - 替代原 startClipboardWatcher() 的简单 setInterval
 */

const ClipboardBuffer = require('./ClipboardBuffer');
const FreqController = require('./FreqController');
const StateDetector = require('./StateDetector');
const AssociationHandler = require('./associationHandler');
const { getClipboardHash } = require('./hashUtils');

class ClipboardScheduler {
  constructor(options = {}) {
    this.clipboard = options.clipboard;
    this.powerMonitor = options.powerMonitor;
    this.preClassifyFn = options.preClassifyFn;
    this.analyzeFn = options.analyzeFn;
    this.mainWindow = options.mainWindow;
    this.notebook = options.notebook;
    this.getSettingFn = options.getSettingFn;
    this.processedHashes = options.processedHashes || new Set();
    this.maxHashes = options.maxHashes || 500;
    // 图片去重 hash 集（基于像素内容的 SHA-256）— 用于粘贴时去重
    // 注意：剪贴板轮询不再自动保存图片，图片保存改为粘贴触发
    this.processedImageHashes = options.processedImageHashes || new Set();

    // 暂存器
    this.buffer = new ClipboardBuffer({
      maxFragments: 20,
      maxTotalLength: 3000,
      stableTimeoutNormal: 5000,
      stableTimeoutHighFreq: 7000,
      stableTimeoutUltraFreq: 10000
    });
    this.buffer.onStable = (mergedText, fragmentCount, fragmentHashes) => {
      this._onBufferStable(mergedText, fragmentCount, fragmentHashes);
    };
    // Buffer 日志转发到 DevTools
    this.buffer.setLogTarget((msg) => {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        try {
          this.mainWindow.webContents.send('clipboard-log', msg);
        } catch (_) {}
      }
    });

    // 频率控制器（初始值从设置读取，后续可通过 updateFreqConfig 更新）
    this.freqController = new FreqController(this._readFreqConfig());
    this._disabledInterval = this._readDisabledInterval();

    // 状态检测器
    this.stateDetector = new StateDetector(this.powerMonitor);
    this.stateDetector.onLock = () => { this._pause(); };
    this.stateDetector.onUnlock = () => { this._resume(); };

    // 关联处理器
    this.associationHandler = new AssociationHandler(this.notebook);

    // 调度状态
    this.isRunning = false;
    this.pollTimer = null;
    this.lastClipboardText = '';
    this.isAnalyzing = false;
    this._pollCount = 0; // 轮询计数

    // 图片去重 hash 集（基于像素内容的 SHA-256）— 用于粘贴时去重
    // 注意：剪贴板轮询不再自动保存图片，图片保存改为粘贴触发

    // 待重试的分析队列
    this.pendingAnalysis = [];
    this.maxPending = 5;

    // 🔧 安全重置：如果 isAnalyzing 卡住超过 60s，自动恢复
    // 防止 API 超时或异常导致 isAnalyzing 永远为 true
    this._analysisStartTime = null;
    this._safetyResetTimer = null;

    // 清理计时器
    this.cleanupTimer = null;
    this._heartbeatTimer = null;

    // 上次轮询间隔（日志节流用）
    this._lastPollInterval = 0;
    // "无变化"日志节流：每5秒最多输出一次
    this._lastNoChangeLogTime = 0;
  }

  /**
   * 双通道日志：终端 + DevTools Console
   */
  _log(msg) {
    console.log(msg);
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      try {
        this.mainWindow.webContents.send('clipboard-log', msg);
      } catch (_) {}
    }
  }

  /**
   * 启动调度
   */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;

    this._log('[Scheduler] 🚀 启动剪贴板调度器');
    this._log(`[Scheduler] 配置: 动态频率=${this._isEnabled('clipboard_freq_enabled')} 缓冲区=${this._isEnabled('clipboard_buffer_enabled')} 已处理哈希=${this.processedHashes.size}条`);
    
    // 首次轮询：读取当前剪贴板内容
    try {
      const currentText = this.clipboard.readText();
      if (currentText) {
        this.lastClipboardText = currentText;
        this._log(`[Scheduler] 📋 当前剪贴板内容: "${currentText.substring(0, 60).replace(/\n/g, '↵')}${currentText.length > 60 ? '...' : ''}" (${currentText.length}字)`);
      } else {
        this._log(`[Scheduler] 📋 当前剪贴板为空`);
      }
    } catch (e) {
      this._log(`[Scheduler] ❌ 读取剪贴板失败: ${e.message}`);
    }
    
    this._scheduleNextPoll();

    // 每小时清理频率历史
    this.cleanupTimer = setInterval(() => {
      this.freqController.cleanup();
    }, 3600000);
    
    // 🔧 每60秒输出心跳日志，确认调度器在运行
    this._heartbeatTimer = setInterval(() => {
      if (this.isRunning) {
        const analyzingDur = this.isAnalyzing && this._analysisStartTime ? ` ${Math.round((Date.now() - this._analysisStartTime) / 1000)}s` : '';
        this._log(`[Scheduler] 💓 心跳 | 运行中 | isAnalyzing=${this.isAnalyzing}${analyzingDur} | 缓冲区=${this.buffer.fragmentCount}条 | 已处理=${this.processedHashes.size} | 排队=${this.pendingAnalysis.length}`);
      }
    }, 60000);
  }

  /**
   * 停止调度
   */
  stop() {
    this.isRunning = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._safetyResetTimer) {
      clearTimeout(this._safetyResetTimer);
      this._safetyResetTimer = null;
    }
    this.buffer.destroy();
    this.stateDetector.destroy();
    this.pendingAnalysis = [];
    this._log('[Scheduler] 已停止');
  }

  /**
   * 调度下一次轮询（日志只在间隔变化时输出）
   */
  _scheduleNextPoll() {
    if (!this.isRunning) return;

    const interval = this._isEnabled('clipboard_freq_enabled')
      ? this.freqController.computeInterval()
      : this._disabledInterval;

    // 只在间隔变化时输出日志，避免刷屏
    if (interval !== this._lastPollInterval) {
      const mode = interval <= 300 ? '🟢活跃' : interval <= 1000 ? '🟡正常' : interval >= 10000 ? (interval >= 15000 ? '⚪空闲' : '🔴频率控制已关闭') : '⚪空闲';
      this._log(`[Scheduler] ⏱️ 轮询间隔变化: ${this._lastPollInterval}ms → ${interval}ms ${mode}`);
      this._lastPollInterval = interval;
    }

    this.pollTimer = setTimeout(() => {
      this._poll();
      this._scheduleNextPoll();
    }, interval);
  }

  /**
   * 执行一次轮询
   */
  _poll() {
    if (!this.isRunning) return;
    if (this.stateDetector.isPaused) return;

    this._pollCount++;
    try {
      // ===== 检测剪贴板文本（图片不再自动保存，改为粘贴触发） =====
      const currentText = this.clipboard.readText();
      
      // 无文本
      if (!currentText) {
        if (this._pollCount <= 3) {
          this._log(`[Scheduler] 🔘 第${this._pollCount}次轮询: 剪贴板为空`);
        }
        return;
      }
      
      // 无变化（节流日志：5秒最多输出一次）
      if (currentText === this.lastClipboardText) {
        const now = Date.now();
        if (now - this._lastNoChangeLogTime > 5000) {
          this._log(`[Scheduler] 🔘 无变化 | 剪贴板: "${currentText.substring(0, 40).replace(/\n/g, '↵')}..."`);
          this._lastNoChangeLogTime = now;
        }
        return;
      }

      // 去重检查（已处理过的内容）
      const hash = getClipboardHash(currentText);
      if (this.processedHashes.has(hash)) {
        this._log(`[Scheduler] 🔁 已处理过，跳过: "${currentText.substring(0, 40).replace(/\n/g, '↵')}..."`);
        this.lastClipboardText = currentText;
        return;
      }

      this._log(`[Scheduler] 📋 ✨ 检测到剪贴板变化: "${currentText.substring(0, 80).replace(/\n/g, '↵')}${currentText.length > 80 ? '...' : ''}" (${currentText.length}字)`);
      this.lastClipboardText = currentText;

      // 文本内容走缓冲区或直接分析（图文混合也按文本处理）
      if (this._isEnabled('clipboard_buffer_enabled')) {
        this._handleWithBuffer(currentText);
      } else {
        this._log(`[Scheduler] ⚡ 无缓冲模式，直接分析`);
        this._doAnalyze(currentText);
      }
    } catch (e) {
      this._log(`[Scheduler] ❌ 轮询错误: ${e.message}`);
    }
  }

  /**
   * 通过暂存器处理（聚合模式）— 仅处理文本，图文混合按文本处理
   * @param {string} text - 剪贴板文本
   */
  _handleWithBuffer(text) {
    // 轻量 preClassify 入场过滤
    if (this.preClassifyFn) {
      const preResult = this.preClassifyFn(text);
      if (!preResult.shouldAnalyze) {
        this._log(`[Scheduler] 🚫 预分类拒绝: ${preResult.reason} | "${text.substring(0, 30).replace(/\n/g, '↵')}..."`);
        this._markProcessed(getClipboardHash(text));
        return;
      }
      this._log(`[Scheduler] ✅ 预分类通过: ${preResult.reason}`);
    }

    // 记录复制事件，获取建议的稳定超时
    const stableTimeout = this.freqController.recordCopy();
    const freqStats = this._getFreqStats();

    // 通知前端暂存状态
    this._sendBufferStatus();

    // 追加到暂存器
    const prevCount = this.buffer.fragmentCount;
    this.buffer.addFragment(text, null, stableTimeout);
    this._log(`[Scheduler] 📦 暂存第${prevCount + 1}条 → 缓冲区现有${this.buffer.fragmentCount}条, 共${this.buffer.totalLength}字 | 等待${stableTimeout}ms后合并 | 频率: ${freqStats}`);
  }

  /**
   * 获取频率统计摘要
   */
  _getFreqStats() {
    const now = Date.now();
    const ts = this.freqController.lastCopyTimestamps;
    const recent3s = ts.filter(t => now - t < 3000).length;
    const recent5s = ts.filter(t => now - t < 5000).length;
    const recent10s = ts.filter(t => now - t < 10000).length;
    return `3s:${recent3s}次 5s:${recent5s}次 10s:${recent10s}次`;
  }

  /**
   * 暂存器稳定回调
   * 🔧 修复：先调用AI分析，分析成功后再标记哈希（之前是先标记导致分析被跳过）
   */
  _onBufferStable(mergedText, fragmentCount, fragmentHashes, rawJoinedText) {
    this._log(`[Scheduler] ✨ 缓冲区稳定! ${fragmentCount}条内容已合并, 共${mergedText.length}字`);
    if (fragmentCount > 1) {
      this._log(`[Scheduler] 📝 合并预览: "${mergedText.substring(0, 120).replace(/\n/g, '↵')}..."`);
    } else {
      this._log(`[Scheduler] 📝 单条内容: "${mergedText.substring(0, 80).replace(/\n/g, '↵')}..."`);
    }

    // 检查合并后文本是否已处理
    const hash = getClipboardHash(mergedText);
    if (this.processedHashes.has(hash)) {
      this._log('[Scheduler] 🔁 合并文本已处理过，跳过');
      return;
    }

    // 🔧 关键修复：先不标记哈希！等 AI 分析完成后再标记
    // 保存 fragmentHashes，在 onAnalysisComplete 后统一标记
    this._pendingFragmentHashes = fragmentHashes || [];
    // 保存 fragmentCount 和 rawJoinedText，用于 AI 优化合并文本
    this._pendingFragmentCount = fragmentCount;
    this._pendingRawJoinedText = rawJoinedText || '';

    // 调用分析函数（纯文本，无图片）
    this._log(`[Scheduler] 🤖 提交AI分析...`);
    this._doAnalyze(mergedText);
  }

  /**
   * 执行分析（带重试机制）— 纯文本，图片由粘贴触发单独处理
   * @param {string} text - 待分析文本
   */
  async _doAnalyze(text) {
    if (this.isAnalyzing) {
      if (this.pendingAnalysis.length < this.maxPending) {
        this.pendingAnalysis.push(text);
        this._log(`[Scheduler] ⏳ AI正在分析中，加入等待队列 (排队: ${this.pendingAnalysis.length})`);
      } else {
        this._log('[Scheduler] ❌ AI忙碌且队列已满，丢弃内容');
      }
      return;
    }

    // 🔧 关键修复：设置 isAnalyzing 标志
    this.isAnalyzing = true;
    this._analysisStartTime = Date.now();

    // 🔧 安全重置：60s 后如果 isAnalyzing 仍为 true，强制恢复
    if (this._safetyResetTimer) clearTimeout(this._safetyResetTimer);
    this._safetyResetTimer = setTimeout(() => {
      if (this.isAnalyzing) {
        this._log(`[Scheduler] ⚠️ isAnalyzing 已持续 ${Math.round((Date.now() - this._analysisStartTime) / 1000)}s，可能卡死，强制恢复`);
        this.isAnalyzing = false;
        this._pendingFragmentHashes = null;
        this._analysisStartTime = null;
        // 处理待重试队列
        if (this.pendingAnalysis.length > 0) {
          const next = this.pendingAnalysis.shift();
          this._log(`[Scheduler] 🔄 安全重置后处理排队内容 (剩余排队: ${this.pendingAnalysis.length})`);
          setImmediate(() => this._doAnalyze(next));
        }
      }
    }, 60000);

    if (this.analyzeFn) {
      this._log(`[Scheduler] 🚀 开始AI分析 (${text.length}字)...`);
      try {
        const result = this.analyzeFn(text);
        // 如果 analyzeFn 返回 Promise（async 函数），await 它
        if (result && typeof result.then === 'function') {
          await result;
          this._log(`[Scheduler] ✅ analyzeFn Promise resolved`);
        }
      } catch (err) {
        this._log(`[Scheduler] ❌ analyzeFn 异常: ${err.message}\n${err.stack}`);
        // 即使出错也要重置 isAnalyzing
        this.isAnalyzing = false;
        this._analysisStartTime = null;
        if (this._safetyResetTimer) {
          clearTimeout(this._safetyResetTimer);
          this._safetyResetTimer = null;
        }
        this._pendingFragmentHashes = null;
        // 处理待重试队列
        if (this.pendingAnalysis.length > 0) {
          const next = this.pendingAnalysis.shift();
          this._log(`[Scheduler] 🔄 异常后处理排队内容 (剩余排队: ${this.pendingAnalysis.length})`);
          setImmediate(() => this._doAnalyze(next));
        }
      }
    } else {
      this.isAnalyzing = false;
    }
  }

  /**
   * 通知分析完成（由 analyzeFn 的 finally 块调用）
   * @param {boolean} markProcessed - 是否将片段哈希标记为已处理。
   *        成功 / 有意拒绝（闲聊）传 true；因每日限额、接口异常等临时原因
   *        未能分析时传 false：仅复位忙碌状态并排队稍后重试，内容保持可再分析。
   */
  onAnalysisComplete(markProcessed = true) {
    const elapsed = this._analysisStartTime ? Math.round((Date.now() - this._analysisStartTime) / 1000) : 0;
    this.isAnalyzing = false;
    this._analysisStartTime = null;
    if (this._safetyResetTimer) {
      clearTimeout(this._safetyResetTimer);
      this._safetyResetTimer = null;
    }
    this._log(`[Scheduler] ✅ AI分析完成 (耗时: ${elapsed}s, 标记已处理=${markProcessed})`);

    // 仅在真正处理完时标记片段哈希；临时跳过不标记，保留稍后重试的机会
    if (markProcessed && this._pendingFragmentHashes && this._pendingFragmentHashes.length > 0) {
      for (const fragHash of this._pendingFragmentHashes) {
        this._markProcessed(fragHash);
      }
      this._log(`[Scheduler] 🔖 已标记${this._pendingFragmentHashes.length}个片段为已处理`);
    }
    this._pendingFragmentHashes = null;

    // 处理待重试队列
    if (this.pendingAnalysis.length > 0) {
      const next = this.pendingAnalysis.shift();
      this._log(`[Scheduler] 🔄 处理排队内容 (剩余排队: ${this.pendingAnalysis.length})`);
      setImmediate(() => {
        this._doAnalyze(next);
      });
    }
  }

  /**
   * 清除已处理哈希（测试用）
   */
  clearProcessedHashes() {
    this.processedHashes.clear();
    this._log('[Scheduler] 🗑️ 已清除所有处理哈希，可重新检测之前的内容');
  }

  /**
   * 标记哈希为已处理
   */
  _markProcessed(hash) {
    this.processedHashes.add(hash);
    if (this.processedHashes.size > this.maxHashes) {
      const first = this.processedHashes.values().next().value;
      this.processedHashes.delete(first);
    }
  }

  /**
   * 发送暂存状态到前端
   */
  _sendBufferStatus() {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('clipboard-buffer-status', {
        fragmentCount: this.buffer.fragmentCount,
        totalLength: this.buffer.totalLength,
        isStable: this.buffer.isStable
      });
    }
  }

  /**
   * 暂停（屏幕锁定等）
   */
  _pause() {
    if (this.buffer.hasContent) {
      this.buffer._forceStable();
    }
  }

  /**
   * 恢复（屏幕解锁等）
   */
  _resume() {
    try {
      const currentText = this.clipboard.readText();
      if (currentText && currentText !== this.lastClipboardText) {
        this.lastClipboardText = currentText;
        if (this._isEnabled('clipboard_buffer_enabled')) {
          this._handleWithBuffer(currentText);
        } else {
          this._doAnalyze(currentText);
        }
      }
    } catch (e) {
      this._log(`[Scheduler] 恢复检查错误: ${e.message}`);
    }
  }

  getAssociationHandler() {
    return this.associationHandler;
  }

  /**
   * 检查图片 hash 是否已处理过（粘贴时去重用）
   * @param {string} imageHash - SHA-256 hash
   * @returns {boolean}
   */
  hasProcessedImage(imageHash) {
    return this.processedImageHashes.has(imageHash);
  }

  /**
   * 标记图片 hash 为已处理（粘贴保存后调用）
   * @param {string} imageHash - SHA-256 hash
   */
  markImageProcessed(imageHash) {
    this.processedImageHashes.add(imageHash);
    if (this.processedImageHashes.size > this.maxHashes) {
      const arr = Array.from(this.processedImageHashes);
      this.processedImageHashes = new Set(arr.slice(-this.maxHashes));
    }
  }

  setNotebook(notebook) {
    this.notebook = notebook;
    this.associationHandler.notebook = notebook;
  }

  setMainWindow(win) {
    this.mainWindow = win;
  }

  _isEnabled(key) {
    if (this.getSettingFn) {
      const val = this.getSettingFn(key);
      return val !== false && val !== 'false';
    }
    return true;
  }

  /**
   * 从设置读取频率配置
   */
  _readFreqConfig() {
    const get = (key, defaultVal) => {
      if (this.getSettingFn) {
        const v = parseInt(this.getSettingFn(key));
        return isNaN(v) ? defaultVal : v;
      }
      return defaultVal;
    };
    return {
      activeInterval: get('clipboard_freq_active', 200),
      normalInterval: get('clipboard_freq_normal', 800),
      idleInterval: get('clipboard_freq_idle', 15000),
      idleThreshold: get('clipboard_idle_threshold', 60000),
      activeThreshold: get('clipboard_active_threshold', 10000),
    };
  }

  /**
   * 从设置读取频率控制关闭时的固定间隔
   */
  _readDisabledInterval() {
    if (this.getSettingFn) {
      const v = parseInt(this.getSettingFn('clipboard_freq_disabled'));
      if (!isNaN(v)) return v;
    }
    return 10000;
  }

  /**
   * 更新频率配置（设置变更后调用）
   */
  updateFreqConfig() {
    const config = this._readFreqConfig();
    this.freqController.normalInterval = config.normalInterval;
    this.freqController.activeInterval = config.activeInterval;
    this.freqController.idleInterval = config.idleInterval;
    this.freqController.idleThreshold = config.idleThreshold;
    this.freqController.activeThreshold = config.activeThreshold;
    this._disabledInterval = this._readDisabledInterval();
    // 重置上次间隔记录，强制下次轮询输出新间隔日志
    this._lastPollInterval = -1;
    this._log(`[Scheduler] ⚙️ 频率配置已更新: 活跃=${config.activeInterval}ms 正常=${config.normalInterval}ms 空闲=${config.idleInterval}ms 关闭=${this._disabledInterval}ms`);
  }
}

module.exports = ClipboardScheduler;
