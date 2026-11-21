'use strict';

/**
 * 配置读写适配器
 *
 * 目标：对话写入必须复用各域现有的保存链路，而不是直接改 settings.json。
 *  - settings：主进程 settingsCache（LLM / ADP / CC / DSH / ASR）
 *  - pet：PetManager.updateSetting（持久化 + 缩放/置顶立即生效 + 广播）
 *  - clipboard：剪贴板域更新函数（持久化 + scheduler.updateFreqConfig 实时生效）
 *  - ui-only：渲染层 localStorage，本期只读展示，不写
 *
 * 所有 getter / setter 均通过参数注入，禁止 require 主入口。
 */

function createAdapters(deps) {
  const getSetting = deps.getSetting;
  const setSetting = deps.setSetting;
  const updatePetSetting = deps.updatePetSetting;
  const updateClipboard = deps.updateClipboard;

  function rawValue(item) {
    if (item.adapter === 'ui-only') return undefined;
    try { return getSetting(item.storageKey); } catch (_) { return undefined; }
  }

  /** 读取并归一化（secret 仍返回原文，由 service 决定是否脱敏） */
  function read(item) {
    if (item.adapter === 'ui-only') return undefined;
    const raw = rawValue(item);
    if (raw === undefined || raw === null) return item.default;
    if (item.type === 'boolean') return raw !== false && raw !== 'false';
    if (item.type === 'number') {
      const n = Number(raw);
      return Number.isFinite(n) ? n : item.default;
    }
    if (item.type === 'json') {
      if (typeof raw === 'string') {
        try { return JSON.parse(raw); } catch (_) { return raw; }
      }
      return raw;
    }
    return raw;
  }

  function normalizeForWrite(item, value) {
    if (item.type === 'boolean') return value === true || value === 'true';
    if (item.type === 'number') return Number(value);
    if (item.type === 'json') {
      if (typeof value === 'string') {
        JSON.parse(value); // 语法校验，失败直接抛出
        return value;
      }
      return JSON.stringify(value);
    }
    return String(value);
  }

  /** 写入并返回归一化后的值；失败抛出 Error */
  function write(item, value) {
    if (!item.writable || item.adapter === 'ui-only') {
      throw new Error(`配置项「${item.label}」暂不支持对话写入，请在设置界面修改`);
    }
    const normalized = normalizeForWrite(item, value);

    if (item.adapter === 'pet') {
      if (typeof updatePetSetting !== 'function') throw new Error('桌面宠物未启动，无法修改该配置');
      updatePetSetting(item.storageKey, normalized);
      return normalized;
    }

    if (item.adapter === 'clipboard') {
      if (typeof updateClipboard !== 'function') throw new Error('剪贴板服务不可用，无法修改该配置');
      updateClipboard({ [item.storageKey]: normalized });
      return normalized;
    }

    // DSH 专属 Key：写入时同步登记归属 provider，避免 getDSHConfig() 因归属不一致而忽略新 Key
    if (item.adapter === 'dsh') {
      setSetting(item.storageKey, normalized);
      if (item.key === 'dsh.apiKey') {
        let provider = '';
        try { provider = getSetting('dsh_provider') || ''; } catch (_) {}
        setSetting('dsh_api_key_provider', provider || 'volcano-ark');
      }
      return normalized;
    }

    setSetting(item.storageKey, normalized);
    return normalized;
  }

  return { read, write };
}

module.exports = { createAdapters };
