'use strict';

/**
 * 配置域网关路由（DSH 对话 / CLI / 界面共用同一条写入链路）
 *
 * 依赖 ctx.configService（main.js 装配后注入 startGateway）。
 * 语义：
 *  - PUT /api/config 默认 dryRun=true，只预览不写入；必须 confirm=true 才落盘。
 *  - secret 项读取只返回「已配置/未配置」，写入后不回显明文。
 *  - 审计只记录 key/动作/结果，不记录配置值。
 */

function serviceOf(ctx) {
  const svc = ctx && ctx.configService;
  if (!svc) throw new Error('配置服务不可用（请重启 Memora 后再试）');
  return svc;
}

function splitKeys(raw) {
  if (!raw) return undefined;
  const keys = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  return keys.length ? keys : undefined;
}

function registerConfigRoutes(route) {
  // 配置项清单（不含值）
  route('GET', '/api/config/schema', ({ query, ctx }) =>
    serviceOf(ctx).listSchema({ group: query.group }));

  // 配置项当前值（secret 脱敏）
  route('GET', '/api/config/values', ({ query, ctx }) =>
    serviceOf(ctx).getValues({ group: query.group, keys: splitKeys(query.keys) }));

  // 修改配置：默认预览，confirm=true 才写入
  route('PUT', '/api/config', ({ body, ctx }) =>
    serviceOf(ctx).setValues({
      changes: body.changes,
      dryRun: body.dryRun !== false,
      confirm: body.confirm === true,
      source: body.source === 'cli' ? 'cli' : (body.source || 'mcp'),
    }));

  // 恢复默认值：同样两段式
  route('POST', '/api/config/reset', ({ body, ctx }) =>
    serviceOf(ctx).resetValues({
      keys: body.keys,
      group: body.group,
      dryRun: body.dryRun !== false,
      confirm: body.confirm === true,
      source: body.source === 'cli' ? 'cli' : (body.source || 'mcp'),
    }));

  // 配置变更审计（不含值）
  route('GET', '/api/config/audit', ({ query, ctx }) => {
    const n = parseInt(query.limit || '100', 10);
    return serviceOf(ctx).auditList(Number.isFinite(n) && n > 0 ? Math.min(n, 500) : 100);
  });
}

module.exports = { registerConfigRoutes };
