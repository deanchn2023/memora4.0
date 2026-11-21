'use strict';

/**
 * 配置服务：对话配置的唯一写入口
 *
 * 流程：校验 → 预览(dryRun) → 确认(confirm) → 逐项写适配器 → 审计 → 广播 → DSH 重载
 * 约束：
 *  - 未知 key / 只读项 / 非法类型一律拒绝，不产生部分写入（先整体校验）。
 *  - secret 项 before/after 只返回「已配置/未配置」，永不回显明文。
 *  - 同一时间只允许一个写任务（串行队列），避免并发覆盖。
 */

const MAX_CHANGES = 50;

function createConfigService(deps) {
  const registry = deps.registry;
  const adapters = deps.adapters;
  const audit = deps.audit;
  const broadcast = typeof deps.broadcast === 'function' ? deps.broadcast : () => {};
  const reloadDsh = typeof deps.reloadDsh === 'function' ? deps.reloadDsh : async () => {};

  let queue = Promise.resolve();

  function runExclusive(fn) {
    const next = queue.then(fn, fn);
    queue = next.then(() => {}, () => {});
    return next;
  }

  function mask(item, value) {
    if (item.sensitivity === 'secret') return value ? '已配置（不回显）' : '未配置';
    if (item.type === 'boolean') return value ? '开启' : '关闭';
    if (value === undefined || value === null || value === '') return item.writable ? '未设置' : '—';
    return value;
  }

  function describeItem(item, { withValue } = { withValue: true }) {
    const out = registry.publicItem(item);
    if (!withValue) return out;
    if (item.adapter === 'ui-only') {
      return { ...out, value: null, display: '需在设置中修改', isSet: false };
    }
    const value = adapters.read(item);
    if (item.sensitivity === 'secret') {
      return { ...out, value: null, display: value ? '已配置（脱敏）' : '未配置', isSet: !!value };
    }
    return { ...out, value, display: mask(item, value), isSet: value !== undefined && value !== '' };
  }

  function listSchema({ group } = {}) {
    return {
      groups: registry.getGroups(),
      total: registry.ITEMS.length,
      items: registry.listItems(group).map((i) => describeItem(i, { withValue: false })),
    };
  }

  function getValues({ group, keys } = {}) {
    let items;
    if (Array.isArray(keys) && keys.length) {
      items = keys.map((k) => {
        const item = registry.getItem(k);
        if (!item) throw new Error(`未知配置项: ${k}`);
        return item;
      });
    } else {
      items = registry.listItems(group);
    }
    return {
      groups: registry.getGroups(),
      total: items.length,
      items: items.map((i) => describeItem(i)),
    };
  }

  function validateValue(item, raw) {
    if (item.type === 'boolean') {
      if (typeof raw !== 'boolean' && raw !== 'true' && raw !== 'false') {
        throw new Error(`配置项「${item.label}」需要布尔值（true/false）`);
      }
      return;
    }
    if (item.type === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`配置项「${item.label}」需要数字`);
      if (item.min !== undefined && n < item.min) throw new Error(`配置项「${item.label}」不能小于 ${item.min}`);
      if (item.max !== undefined && n > item.max) throw new Error(`配置项「${item.label}」不能大于 ${item.max}`);
      return;
    }
    if (item.type === 'enum') {
      if (!Array.isArray(item.enumValues) || !item.enumValues.includes(String(raw))) {
        throw new Error(`配置项「${item.label}」只能是: ${(item.enumValues || []).join(' / ')}`);
      }
      return;
    }
    if (item.type === 'json') {
      try {
        if (typeof raw === 'string') JSON.parse(raw);
        else JSON.stringify(raw);
      } catch (_) {
        throw new Error(`配置项「${item.label}」需要合法 JSON`);
      }
      return;
    }
    if (typeof raw !== 'string') throw new Error(`配置项「${item.label}」需要字符串`);
    if (item.maxLength && raw.length > item.maxLength) {
      throw new Error(`配置项「${item.label}」长度不能超过 ${item.maxLength}`);
    }
  }

  function normalizeChanges(changes) {
    if (!Array.isArray(changes) || changes.length === 0) throw new Error('changes 不能为空');
    if (changes.length > MAX_CHANGES) throw new Error(`一次最多修改 ${MAX_CHANGES} 项配置`);
    const seen = new Set();
    const parsed = [];
    for (const change of changes) {
      if (!change || typeof change !== 'object') throw new Error('changes 每项必须是 { key, value }');
      const key = String(change.key || '').trim();
      if (!key) throw new Error('配置项 key 不能为空');
      if (seen.has(key)) throw new Error(`配置项重复: ${key}`);
      seen.add(key);
      const item = registry.getItem(key);
      if (!item) {
        const sample = registry.ITEMS.filter((i) => i.writable).slice(0, 6).map((i) => i.key).join(', ');
        throw new Error(`未知配置项: ${key}。可用示例: ${sample}`);
      }
      if (!item.writable || item.adapter === 'ui-only') {
        throw new Error(`配置项「${item.label}」暂不支持对话写入，请在设置界面修改`);
      }
      validateValue(item, change.value);
      parsed.push({ item, value: change.value });
    }
    return parsed;
  }

  async function applyChanges(parsed, { source, action }) {
    const applied = [];
    const errors = [];

    for (const { item, value } of parsed) {
      const before = adapters.read(item);
      try {
        const after = adapters.write(item, value);
        applied.push({
          key: item.key,
          label: item.label,
          apply: item.apply,
          before: mask(item, before),
          after: mask(item, after),
        });
        audit.append({ source, key: item.key, action, ok: true });
      } catch (e) {
        errors.push({ key: item.key, label: item.label, error: e.message });
        audit.append({ source, key: item.key, action, ok: false, error: e.message });
      }
    }

    const needsDsh = parsed.some(({ item }) => item.apply === 'dsh' || item.domain === 'llm');
    const restartRequired = parsed.some(({ item }) => item.apply === 'restart');
    const warnings = [];

    if (needsDsh && applied.length > 0) {
      try {
        await reloadDsh();
        warnings.push('DSH 运行时/工作台已按新配置重载');
      } catch (e) {
        warnings.push(`DSH 重载失败，将在下次启动时生效: ${e.message}`);
      }
    }
    if (restartRequired) warnings.push('部分配置需要重启 Memora 后生效');

    if (applied.length > 0) {
      try { broadcast({ changes: applied, source, restartRequired }); } catch (_) {}
    }

    return { applied, errors, restartRequired, warnings };
  }

  async function setValues({ changes, dryRun = true, confirm = false, source = 'unknown' } = {}) {
    const parsed = normalizeChanges(changes);

    if (dryRun) {
      return {
        dryRun: true,
        changes: parsed.map(({ item, value }) => {
          const before = adapters.read(item);
          return {
            key: item.key,
            label: item.label,
            apply: item.apply,
            before: mask(item, before),
            after: mask(item, item.sensitivity === 'secret' ? String(value || '') : value),
            requiresConfirm: item.requiresConfirm,
          };
        }),
        requiresConfirm: parsed.some(({ item }) => item.requiresConfirm),
        restartRequired: parsed.some(({ item }) => item.apply === 'restart'),
        message: '预览模式：未写入。用户确认后请再次调用并传 confirm=true。',
      };
    }

    if (!confirm) {
      throw new Error('写入配置需要用户确认：请先以 dryRun=true 预览，确认后再次调用并传 confirm=true');
    }

    return runExclusive(async () => {
      const result = await applyChanges(parsed, { source, action: 'set' });
      return { dryRun: false, ...result };
    });
  }

  async function resetValues({ keys, group, confirm = false, source = 'unknown', dryRun = false } = {}) {
    let items;
    if (Array.isArray(keys) && keys.length) {
      items = keys.map((k) => {
        const item = registry.getItem(k);
        if (!item) throw new Error(`未知配置项: ${k}`);
        return item;
      });
    } else if (group) {
      items = registry.listItems(group).filter((i) => i.writable);
    } else {
      throw new Error('reset 需要提供 keys 或 group');
    }
    items = items.filter((i) => i.writable);
    if (items.length === 0) throw new Error('没有可重置的配置项');

    const changes = items.map((item) => ({ key: item.key, value: item.default }));
    return setValues({ changes, dryRun, confirm, source });
  }

  function auditList(limit) {
    return { items: audit.list(limit) };
  }

  return { listSchema, getValues, setValues, resetValues, auditList };
}

module.exports = { createConfigService };
