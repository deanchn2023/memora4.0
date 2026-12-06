/**
 * bin/commands/engineering-release.js
 * memora release 子命令（发布上下文 / 发布记录 / 列表 / 详情）
 *
 * 通过 createReleaseCommands(deps) 工厂注入通用依赖，禁止反向 require 入口文件。
 */
'use strict';

const path = require('path');

function boolFlag(flags, ...names) {
  for (const name of names) {
    const raw = flags[name];
    if (raw === undefined) continue;
    if (raw === true) return true;
    if (raw === false) return false;
    const v = String(raw).toLowerCase();
    if (['true', '1', 'yes', 'y', 'on'].includes(v)) return true;
    if (['false', '0', 'no', 'n', 'off'].includes(v)) return false;
    return true;
  }
  return undefined;
}

function jsonFlag(fail, flags, ...names) {
  let raw = '';
  for (const name of names) {
    if (flags[name] !== undefined && flags[name] !== true && flags[name] !== '') {
      raw = String(flags[name]);
      break;
    }
  }
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('not array');
    return value;
  } catch (_) {
    throw fail('INVALID_JSON_FLAG', '--resources-json 必须是 JSON 数组');
  }
}

/**
 * @param {object} deps
 * @param {Function} deps.fail
 * @param {Function} deps.isGatewayDown
 * @param {Function} deps.queueWrite
 * @param {Function} deps.readRel
 * @param {Function} deps.strFlag
 * @param {Function} deps.resolveProject
 * @param {Function} deps.listFromFile
 */
function createReleaseCommands(deps) {
  const { fail, isGatewayDown, queueWrite, readRel, strFlag, resolveProject, listFromFile } = deps;

  async function releaseContext(helpers, flags) {
    const project = await resolveProject(helpers, flags);
    const environment = strFlag(flags, 'env', 'environment') || 'production';
    const out = path.resolve(process.cwd(), strFlag(flags, 'out') || path.join('.memora', 'release.env'));
    const inspect = !!flags['no-out'] || !!flags.inspect;
    if (inspect) {
      // 只查看密钥键名/上次发布信息，不生成 env 文件
      return helpers.request(
        'POST',
        '/api/engineering/projects/' + encodeURIComponent(project.id) + '/release-context',
        { environment }
      );
    }
    try {
      return await helpers.request(
        'POST',
        '/api/engineering/projects/' + encodeURIComponent(project.id) + '/release-context',
        { environment, out }
      );
    } catch (e) {
      if (!isGatewayDown(e)) throw e;
      return {
        queued: true,
        file: queueWrite(helpers, { action: 'release-context', projectId: project.id, environment, out }),
      };
    }
  }

  async function releaseRecord(helpers, flags) {
    const project = await resolveProject(helpers, flags);
    const payload = {
      projectId: project.id,
      environment: strFlag(flags, 'env', 'environment') || 'production',
      version: strFlag(flags, 'version'),
      status: strFlag(flags, 'status') || 'succeeded',
      resultUrl: strFlag(flags, 'result-url', 'resultUrl'),
      summary: strFlag(flags, 'summary'),
      gitCommit: strFlag(flags, 'commit'),
      branch: strFlag(flags, 'branch'),
      source: strFlag(flags, 'source') || 'cli',
    };
    const platform = strFlag(flags, 'platform');
    if (platform) payload.platform = platform;
    const loginRequired = boolFlag(flags, 'login-required', 'loginRequired');
    if (loginRequired !== undefined) payload.loginRequired = loginRequired;
    const operator = strFlag(flags, 'operator', 'user');
    if (operator) payload.operator = operator;
    const loginAccount = strFlag(flags, 'login-account', 'loginAccount', 'account');
    if (loginAccount) payload.loginAccount = loginAccount;
    const agentkitUsed = boolFlag(flags, 'agentkit', 'agentkit-used', 'agentkitUsed');
    if (agentkitUsed !== undefined) payload.agentkitUsed = agentkitUsed;
    const agentkitApp = strFlag(flags, 'agentkit-app', 'agentkitApp');
    if (agentkitApp) payload.agentkitApp = agentkitApp;
    const resources = jsonFlag(fail, flags, 'resources-json', 'resources');
    if (resources) payload.resources = resources;
    try {
      return await helpers.request(
        'POST',
        '/api/engineering/projects/' + encodeURIComponent(project.id) + '/releases',
        payload
      );
    } catch (e) {
      if (!isGatewayDown(e)) throw e;
      return { queued: true, file: queueWrite(helpers, Object.assign({ action: 'release-record' }, payload)) };
    }
  }

  async function releaseList(helpers, flags) {
    const project = await resolveProject(helpers, flags);
    const items = await helpers.apiWithFallback(
      'GET',
      '/api/engineering/projects/' + encodeURIComponent(project.id) + '/releases',
      () => {
        const file = readRel(helpers, path.join('engineering', 'projects', project.id, 'releases.json'));
        const list = listFromFile(file, 'releases');
        return { total: list.length, items: list, readOnly: true };
      }
    );
    return Array.isArray(items) ? { total: items.length, items } : items;
  }

  async function releaseShow(helpers, flags, positional) {
    const id = positional[0] || strFlag(flags, 'release', 'id');
    if (!id) throw fail('RELEASE_ID_REQUIRED');
    return helpers.apiWithFallback(
      'GET',
      '/api/engineering/releases/' + encodeURIComponent(id),
      () => {
        const index = readRel(helpers, path.join('engineering', 'index.json'));
        for (const project of (index && index.projects) || []) {
          const file = readRel(helpers, path.join('engineering', 'projects', project.id, 'releases.json'));
          const hit = listFromFile(file, 'releases').find(r => r.id === id);
          if (hit) return Object.assign({}, hit, { readOnly: true });
        }
        return null;
      },
      'RELEASE_NOT_FOUND'
    );
  }

  /** release 子命令文本渲染；未命中时回退 JSON */
  function renderRelease(action, data, helpers) {
    const out = helpers.out;
    if (action === 'context') {
      out.line('环境: ' + data.environment + ' · 变量 ' + data.keys.length + ' 个');
      out.table(data.keys, [{ key: 'key', label: '变量' }, { key: 'classification', label: '分类' }]);
      if (data.lastRelease) {
        const last = data.lastRelease;
        out.line('上次发布: ' + (last.version || '—') + ' · ' + (last.status || '—') +
          ' · 平台 ' + (last.platform || '—') + ' · 操作人 ' + (last.operator || '—') +
          ' · 资源 ' + (Array.isArray(last.resources) ? last.resources.length : 0) + ' 个');
      }
      if (data.envFile) out.line('临时 env 文件: ' + data.envFile + '（5 分钟内自动删除）');
      if (data.secretUnavailable) out.line('⚠ 研发库锁定或缺少该环境密钥档案：未写入敏感值，请在 Memora 研发库解锁后重试');
      return;
    }
    if (action === 'record') {
      out.line('✓ 已记录发布 ' + data.id + ' · ' + data.environment + ' · ' + data.status +
        (data.platform ? ' · ' + data.platform : '') +
        (data.operator ? ' · ' + data.operator : '') +
        (Array.isArray(data.resources) ? ' · 资源 ' + data.resources.length + ' 个' : ''));
      return;
    }
    if (action === 'list') {
      out.line('发布记录共 ' + data.total + ' 条' + (data.readOnly ? '（只读）' : ''));
      out.table(data.items, [
        { key: 'id', label: 'ID' },
        { key: 'version', label: '版本' },
        { key: 'environment', label: '环境' },
        { key: 'status', label: '状态' },
        { key: 'createdAt', label: '时间' },
      ]);
      return;
    }
    out.json(data);
  }

  return { releaseContext, releaseRecord, releaseList, releaseShow, renderRelease };
}

module.exports = { createReleaseCommands };
