// ============================================================
// skillhub.js - SkillHub 市场集成 IPC 收敛层（主进程）
//
// 所有 skillhub:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 本模块无外部依赖注入；_execAsync 同时导出，回喂 skill 域解压使用。
// ============================================================
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ===== SkillHub 市场集成 =====
const SKILLHUB_CLI = path.join(os.homedir(), '.local', 'bin', 'skillhub');
const EXEC_ENV = { ...process.env, PATH: `/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH || ''}` };

/** 异步执行 shell 命令（不阻塞 Electron 主进程） */
function _execAsync(cmd, options = {}) {
  const { exec } = require('child_process');
  return new Promise((resolve, reject) => {
    exec(cmd, {
      encoding: 'utf-8',
      env: EXEC_ENV,
      ...options,
    }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

/** 安全解析 JSON，处理 CLI 返回纯文本（如 "No skills found."）的情况 */
function _safeJsonParse(output) {
  const trimmed = output.trim();
  if (!trimmed) return null;
  // 尝试 JSON 解析
  try {
    return JSON.parse(trimmed);
  } catch {
    // 提取输出中可能包含的 JSON 块（CLI 可能混入日志）
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try { return JSON.parse(jsonMatch[0]); } catch { /* fall through */ }
    }
    // 非纯文本时返回 null（调用方自行处理）
    return null;
  }
}

function register() {
  // 检查 SkillHub CLI 是否已安装
  ipcMain.handle('skillhub:check', async () => {
    const installed = fs.existsSync(SKILLHUB_CLI);
    return { installed, path: installed ? SKILLHUB_CLI : null };
  });

  // 安装 SkillHub CLI
  ipcMain.handle('skillhub:install-cli', async () => {
    try {
      const cmd = `curl -fsSL https://skillhub-1388575217.cos.ap-guangzhou.myqcloud.com/install/install.sh | bash -s -- --cli-only`;
      await _execAsync(cmd, { timeout: 60000 });
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 搜索 SkillHub 市场技能
  ipcMain.handle('skillhub:search', async (event, { query, limit = 20 }) => {
    try {
      const escapedQuery = query ? query.replace(/"/g, '\\"') : '';
      const cmd = `"${SKILLHUB_CLI}" --skip-self-upgrade search --json --search-limit ${limit} ${escapedQuery ? `"${escapedQuery}"` : ''}`;
      const output = await _execAsync(cmd, { timeout: 15000 });
      const data = _safeJsonParse(output);
      // CLI 在无结果时返回纯文本 "No skills found."，此时 data 为 null
      if (!data) {
        return { success: true, results: [], count: 0, query };
      }
      // 兼容两种格式：{ results: [...] } 或直接 [...]
      const results = Array.isArray(data) ? data : (data.results || []);
      return { success: true, results, count: data.count || results.length, query: data.query || query };
    } catch (e) {
      return { success: false, error: e.message, results: [] };
    }
  });

  // 安装技能到指定目录
  ipcMain.handle('skillhub:install', async (event, { slug, targetDir }) => {
    try {
      fs.mkdirSync(targetDir, { recursive: true });
      const escapedSlug = slug.replace(/"/g, '\\"');
      const cmd = `"${SKILLHUB_CLI}" --skip-self-upgrade install --json --dir "${targetDir}" "${escapedSlug}"`;
      const output = await _execAsync(cmd, { timeout: 60000 });
      const data = _safeJsonParse(output);
      if (!data) {
        // 非 JSON 输出视为成功（CLI 可能输出纯文本确认信息）
        return { success: true, targetDir, slug, name: slug, version: '' };
      }
      return { success: data.success !== false, targetDir: data.targetDir || targetDir, slug: data.slug || slug, name: data.name, version: data.version };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 列出指定目录中已安装的 SkillHub 技能
  ipcMain.handle('skillhub:list', async (event, { dir }) => {
    try {
      const cmd = `"${SKILLHUB_CLI}" --skip-self-upgrade list --dir "${dir}"`;
      const output = await _execAsync(cmd, { timeout: 10000 });
      const trimmed = output.trim();
      if (!trimmed || trimmed.toLowerCase().includes('no skills')) {
        return { success: true, skills: [] };
      }
      // 优先尝试 JSON 解析
      const data = _safeJsonParse(trimmed);
      if (data && Array.isArray(data)) {
        return { success: true, skills: data.map(s => ({ slug: s.slug || s.name || '', version: s.version || '' })) };
      }
      if (data && data.skills && Array.isArray(data.skills)) {
        return { success: true, skills: data.skills };
      }
      // 回退到纯文本行解析
      const skills = trimmed.split('\n').filter(Boolean).map(line => {
        const parts = line.trim().split(/\s+/);
        const version = parts.length > 1 ? parts[parts.length - 1] : '';
        const slug = parts.slice(0, parts.length > 1 ? -1 : undefined).join(' ');
        return { slug, version };
      });
      return { success: true, skills };
    } catch (e) {
      return { success: false, error: e.message, skills: [] };
    }
  });

  // 卸载 SkillHub 技能（删除目录）
  ipcMain.handle('skillhub:uninstall', async (event, { slug, targetDir }) => {
    try {
      const skillDir = path.join(targetDir, slug);
      if (fs.existsSync(skillDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register, execAsync: _execAsync };
