'use strict';

/**
 * MCP 配置工具（对话配置入口，薄壳代理到本地网关）
 *
 * 四个工具：
 *  - memora_config_schema：读取配置项清单（key / 说明 / 类型 / 可写性 / 生效方式）
 *  - memora_config_get：读取当前配置值（secret 只返回是否已配置，不回显明文）
 *  - memora_config_set：修改配置，两段式（先 dryRun 预览 → 用户确认 → confirm=true）
 *  - memora_config_reset：恢复默认值，同样两段式
 *
 * 设计约束：不缓存、不直写 settings.json，全部经主进程 configService。
 */

const SET_DESCRIPTION = '修改 Memora 配置。两段式安全流程：先不传 confirm（默认 dryRun=true）拿到修改预览，向用户逐项说明后，用户明确同意再调用一次并传 confirm=true。密钥类配置只写不回显，不要复述、日志化或推测其明文。';

function register(server, gatewayRequest) {
  server.registerTool({
    name: 'memora_config_schema',
    description: '列出 Memora 全部可配置项（按菜单分组）：包含 key、中文说明、类型、默认值、是否支持对话写入、是否需要确认、生效方式（热更新/需重载 DSH/需重启）；同时给出示例话术，便于引导用户用对话表达要改哪一项。',
    inputSchema: {
      type: 'object',
      properties: {
        group: { type: 'string', enum: ['models', 'experts', 'personal', 'appearance', 'data'], description: '只列出某个分组；不传则返回全部' }
      }
    }
  }, (args) => gatewayRequest('GET', `/api/config/schema${args && args.group ? `?group=${encodeURIComponent(args.group)}` : ''}`).then((d) => server.jsonResult(d)));

  server.registerTool({
    name: 'memora_config_get',
    description: '读取 Memora 配置当前值。可按 keys 精确读取，或按 group 读取整组。API Key / Token 等密钥项只返回 isSet（是否已配置），绝不回显明文。',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'array', items: { type: 'string' }, description: '配置项 key 列表，如 ["dsh.model","dsh.effort"]' },
        group: { type: 'string', enum: ['models', 'experts', 'personal', 'appearance', 'data'], description: '按分组读取（与 keys 二选一）' }
      }
    }
  }, (args) => {
    const keys = args && Array.isArray(args.keys) && args.keys.length ? `keys=${encodeURIComponent(args.keys.join(','))}` : '';
    const group = args && args.group ? `group=${encodeURIComponent(args.group)}` : '';
    const query = [keys, group].filter(Boolean).join('&');
    return gatewayRequest('GET', `/api/config/values${query ? `?${query}` : ''}`).then((d) => server.jsonResult(d));
  });

  server.registerTool({
    name: 'memora_config_set',
    description: SET_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          description: '要修改的配置项列表（一次最多 50 项）',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: '配置项 key，先用 memora_config_schema 查询' },
              value: { description: '新值：字符串/数字/布尔/JSON 字符串，需与 schema 中 type 匹配' }
            },
            required: ['key', 'value']
          }
        },
        confirm: { type: 'boolean', description: '是否已获得用户明确确认并真正写入；默认 false，只预览' }
      },
      required: ['changes']
    }
  }, (args) => gatewayRequest('PUT', '/api/config', {
    changes: args.changes,
    dryRun: args.confirm !== true,
    confirm: args.confirm === true,
    source: 'mcp',
  }).then((d) => server.jsonResult(d)));

  server.registerTool({
    name: 'memora_config_reset',
    description: '把指定配置项或某个分组恢复为默认值。两段式：先预览（confirm 缺省），用户确认后再传 confirm=true 落盘。',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'array', items: { type: 'string' }, description: '要重置的配置项 key 列表' },
        group: { type: 'string', enum: ['models', 'experts', 'personal', 'appearance', 'data'], description: '重置整组（与 keys 二选一）' },
        confirm: { type: 'boolean', description: '是否已获得用户明确确认；默认 false，只预览' }
      }
    }
  }, (args) => gatewayRequest('POST', '/api/config/reset', {
    keys: args && args.keys,
    group: args && args.group,
    dryRun: !(args && args.confirm === true),
    confirm: !!(args && args.confirm === true),
    source: 'mcp',
  }).then((d) => server.jsonResult(d)));
}

module.exports = { register };
