// ============================================================
// skill.js - Skill 管理（v2.7 CC 模式）IPC 收敛层（主进程）
//
// 所有 skill:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：{ getCCConfig, execAsync }
// 注意：
//   1. getCCConfig 属 cc 域仍由 main.js 持有；execAsync 由 skillhub 域模块
//      （main-process/ipc/skillhub.js）导出并回喂，均经同名桥接调用。
//   2. getSkillsDir 随本模块迁出并导出，main.js CC 查询流程的自动安装逻辑复用。
// ============================================================
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

let ctx = {};

// 同名桥接，保持 handler 业务代码逐字一致
function getCCConfig() { return ctx.getCCConfig(); }
function _execAsync(cmd, options = {}) { return ctx.execAsync(cmd, options); }

// Skill 存储目录
function getSkillsDir() {
  const dir = path.join(app.getPath('userData'), 'cc-skills');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function register(deps) {
  ctx = deps || {};

  // 上传 Skill（通过文件路径，避免 IPC 大小限制）
  ipcMain.handle('skill:upload', async (event, { filePath }) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        return { success: false, error: '文件不存在' };
      }
      const fileName = path.basename(filePath);
      if (!fileName.endsWith('.zip')) {
        return { success: false, error: '请上传 .zip 格式的 Skill 包' };
      }

      const skillsDir = getSkillsDir();
      const skillName = fileName.replace(/\.zip$/i, '');
      const skillDir = path.join(skillsDir, skillName);
      if (!fs.existsSync(skillDir)) fs.mkdirSync(skillDir, { recursive: true });

      // 复制 zip 文件到 skills 目录
      const zipPath = path.join(skillsDir, fileName);
      fs.copyFileSync(filePath, zipPath);

      // 解压（macOS/Linux 用系统 unzip，异步避免阻塞主进程）
      try {
        await _execAsync(`unzip -o "${zipPath}" -d "${skillDir}"`, { timeout: 30000 });
      } catch (e) {
        console.warn('[Skill] unzip failed, keeping zip file:', e.message);
      }

      // 删除 zip 文件
      try { fs.unlinkSync(zipPath); } catch (_) {}

      // 读取 skill 描述（如果有 SKILL.md）
      let description = '';
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      if (fs.existsSync(skillMdPath)) {
        const content = fs.readFileSync(skillMdPath, 'utf-8');
        description = content.split('\n\n')[0].substring(0, 200);
      }

      console.log(`[Skill] Uploaded: ${skillName}`);
      return { success: true, name: skillName, description, path: skillDir };
    } catch (e) {
      console.error('[Skill] Upload error:', e);
      return { success: false, error: e.message };
    }
  });

  // 获取已上传但未安装到 CC 的 skill 列表
  // 已安装 = skill 目录在 cc-workspace/.claude/skills/ 中存在链接/副本
  ipcMain.handle('skill:list-with-status', async (event, { ccWorkdir }) => {
    try {
      const workdir = ccWorkdir || getCCConfig().defaultWorkdir || '';
      const installedDir = path.join(workdir, '.claude', 'skills');

      // 1. 读取上传的 skills（来自 userData/cc-skills/）
      const skillsDir = getSkillsDir();
      let skills = [];
      if (fs.existsSync(skillsDir)) {
        const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const skillPath = path.join(skillsDir, entry.name);
            let description = '';
            const skillMdPath = path.join(skillPath, 'SKILL.md');
            if (fs.existsSync(skillMdPath)) {
              try {
                const content = fs.readFileSync(skillMdPath, 'utf-8');
                description = content.split('\n\n')[0].substring(0, 200);
              } catch (_) {}
            }
            skills.push({ name: entry.name, path: skillPath, description, source: 'upload' });
          }
        }
      }

      // 检查每个 skill 是否已安装
      const skillsWithStatus = skills.map(s => {
        const installedPath = path.join(installedDir, s.name);
        const installed = fs.existsSync(installedPath);
        return { ...s, installed };
      });

      // 2. 读取 SkillHub 安装的 skills（来自 ccWorkdir/.claude/skills/ 中非上传来源的）
      const uploadedNames = new Set(skills.map(s => s.name));
      if (fs.existsSync(installedDir)) {
        const installedEntries = fs.readdirSync(installedDir, { withFileTypes: true });
        for (const entry of installedEntries) {
          if (!entry.isDirectory()) continue;
          // 跳过已在上传列表中的（避免重复）
          if (uploadedNames.has(entry.name)) continue;

          const skillPath = path.join(installedDir, entry.name);
          let description = '';
          // 尝试读取 SKILL.md
          const skillMdPath = path.join(skillPath, 'SKILL.md');
          if (fs.existsSync(skillMdPath)) {
            try {
              const content = fs.readFileSync(skillMdPath, 'utf-8');
              description = content.split('\n\n')[0].substring(0, 200);
            } catch (_) {}
          }
          // 如果没有 SKILL.md，尝试读取 CLAUDE.md 或 README.md
          if (!description) {
            for (const readme of ['CLAUDE.md', 'README.md', 'readme.md']) {
              const readmePath = path.join(skillPath, readme);
              if (fs.existsSync(readmePath)) {
                try {
                  const content = fs.readFileSync(readmePath, 'utf-8');
                  description = content.split('\n\n')[0].substring(0, 200);
                } catch (_) {}
                break;
              }
            }
          }
          // 判断来源：通过 lstat 检查是否为符号链接
          const isSymlink = fs.lstatSync(skillPath).isSymbolicLink();
          skillsWithStatus.push({
            name: entry.name,
            path: skillPath,
            description: description || 'CC 工作目录安装',
            source: isSymlink ? 'symlink' : 'cc-workdir',
            installed: true
          });
        }
      }

      return { success: true, skills: skillsWithStatus };
    } catch (e) {
      return { success: false, error: e.message, skills: [] };
    }
  });

  // 安装 skill 到 CC 工作目录（创建 .claude/skills/ 链接）
  ipcMain.handle('skill:install-to-cc', async (event, { skillName, ccWorkdir }) => {
    try {
      const skillsDir = getSkillsDir();
      const skillPath = path.join(skillsDir, skillName);
      if (!fs.existsSync(skillPath)) {
        return { success: false, error: 'Skill 不存在' };
      }
      const workdir = ccWorkdir || getCCConfig().defaultWorkdir;
      const claudeSkillsDir = path.join(workdir, '.claude', 'skills');
      fs.mkdirSync(claudeSkillsDir, { recursive: true });
      const linkPath = path.join(claudeSkillsDir, skillName);
      // 删除已存在的
      try { fs.rmSync(linkPath, { recursive: true, force: true }); } catch (_) {}
      // 优先软链接，失败则复制
      try {
        fs.symlinkSync(skillPath, linkPath);
      } catch (e) {
        fs.cpSync(skillPath, linkPath, { recursive: true });
      }
      console.log(`[Skill] Installed "${skillName}" to ${linkPath}`);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 卸载 CC 工作目录中的 skill
  ipcMain.handle('skill:uninstall-from-cc', async (event, { skillName, ccWorkdir }) => {
    try {
      const workdir = ccWorkdir || getCCConfig().defaultWorkdir;
      const linkPath = path.join(workdir, '.claude', 'skills', skillName);
      if (fs.existsSync(linkPath)) {
        fs.rmSync(linkPath, { recursive: true, force: true });
      }
      console.log(`[Skill] Uninstalled "${skillName}" from CC`);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 列出所有 Skill
  ipcMain.handle('skill:list', async () => {
    try {
      const skillsDir = getSkillsDir();
      const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
      const skills = [];
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const skillPath = path.join(skillsDir, entry.name);
          let description = '';
          const skillMdPath = path.join(skillPath, 'SKILL.md');
          if (fs.existsSync(skillMdPath)) {
            try {
              const content = fs.readFileSync(skillMdPath, 'utf-8');
              description = content.split('\n\n')[0].substring(0, 200);
            } catch (_) {}
          }
          skills.push({ name: entry.name, path: skillPath, description });
        }
      }
      return { success: true, skills };
    } catch (e) {
      return { success: false, error: e.message, skills: [] };
    }
  });

  // 删除 Skill
  ipcMain.handle('skill:delete', async (event, { name }) => {
    try {
      const skillsDir = getSkillsDir();
      const skillPath = path.join(skillsDir, name);
      if (!fs.existsSync(skillPath)) return { success: false, error: 'Skill 不存在' };
      // 安全检查：确保路径在 skillsDir 内
      if (!path.resolve(skillPath).startsWith(path.resolve(skillsDir))) {
        return { success: false, error: '非法路径' };
      }
      fs.rmSync(skillPath, { recursive: true, force: true });
      console.log(`[Skill] Deleted: ${name}`);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 导入 CC 工作目录中的 Skill 到持久存储（userData/cc-skills/）
  ipcMain.handle('skill:import-from-workdir', async (event, { skillName, ccWorkdir }) => {
    try {
      const workdir = ccWorkdir || getCCConfig().defaultWorkdir || '';
      const srcPath = path.join(workdir, '.claude', 'skills', skillName);
      if (!fs.existsSync(srcPath)) {
        return { success: false, error: 'Skill 在工作目录中不存在' };
      }
      const skillsDir = getSkillsDir();
      const destPath = path.join(skillsDir, skillName);
      // 如果已存在，先删除
      if (fs.existsSync(destPath)) {
        fs.rmSync(destPath, { recursive: true, force: true });
      }
      // 复制到持久存储
      fs.cpSync(srcPath, destPath, { recursive: true });
      console.log(`[Skill] Imported from workdir: ${skillName} → ${destPath}`);
      return { success: true, destPath };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 从 CC 工作目录删除 Skill
  ipcMain.handle('skill:delete-from-workdir', async (event, { skillName, ccWorkdir }) => {
    try {
      const workdir = ccWorkdir || getCCConfig().defaultWorkdir || '';
      const skillPath = path.join(workdir, '.claude', 'skills', skillName);
      if (!fs.existsSync(skillPath)) return { success: false, error: 'Skill 不存在' };
      // 安全检查：确保路径在 workdir/.claude/skills/ 内
      const skillsDir = path.join(workdir, '.claude', 'skills');
      if (!path.resolve(skillPath).startsWith(path.resolve(skillsDir))) {
        return { success: false, error: '非法路径' };
      }
      fs.rmSync(skillPath, { recursive: true, force: true });
      console.log(`[Skill] Deleted from workdir: ${skillName}`);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 读取 Skill 详情（完整 SKILL.md + 文件列表 + 元数据解析）
  ipcMain.handle('skill:detail', async (event, { name, ccWorkdir }) => {
    try {
      const skillsDir = getSkillsDir();
      let skillPath = path.join(skillsDir, name);
      let source = 'upload';

      // 如果在上传目录中找不到，尝试在 CC 工作目录中查找
      if (!fs.existsSync(skillPath)) {
        const workdir = ccWorkdir || getCCConfig().defaultWorkdir || '';
        const workdirSkillPath = path.join(workdir, '.claude', 'skills', name);
        if (fs.existsSync(workdirSkillPath)) {
          skillPath = workdirSkillPath;
          source = 'cc-workdir';
        } else {
          return { success: false, error: 'Skill 不存在' };
        }
      }

      // 安全检查：确保路径在 skillsDir 或 workdir/.claude/skills/ 内
      const isUploadPath = path.resolve(skillPath).startsWith(path.resolve(skillsDir));
      const workdir = ccWorkdir || getCCConfig().defaultWorkdir || '';
      const workdirSkillsDir = path.join(workdir, '.claude', 'skills');
      const isWorkdirPath = path.resolve(skillPath).startsWith(path.resolve(workdirSkillsDir));
      if (!isUploadPath && !isWorkdirPath) {
        return { success: false, error: '非法路径' };
      }

      // 读取 SKILL.md 完整内容
      let skillMdContent = '';
      const skillMdPath = path.join(skillPath, 'SKILL.md');
      if (fs.existsSync(skillMdPath)) {
        skillMdContent = fs.readFileSync(skillMdPath, 'utf-8');
      }

      // 解析 SKILL.md frontmatter（YAML 头部）
      let metadata = { name, description: '', version: '', author: '' };
      if (skillMdContent) {
        const fmMatch = skillMdContent.match(/^---\n([\s\S]*?)\n---/);
        if (fmMatch) {
          const yamlText = fmMatch[1];
          // 简单 YAML 解析
          for (const line of yamlText.split('\n')) {
            const m = line.match(/^(\w+):\s*(.+)$/);
            if (m) {
              const key = m[1].trim();
              const val = m[2].trim().replace(/^["']|["']$/g, '');
              if (key === 'name' || key === 'description' || key === 'version' || key === 'author') {
                metadata[key] = val;
              }
            }
          }
        }
        // 如果没有 frontmatter，从第一段提取描述
        if (!metadata.description) {
          metadata.description = skillMdContent.split('\n\n')[0].replace(/^#\s*/, '').substring(0, 500);
        }
      }

      // 列出 skill 目录中的文件
      let files = [];
      try {
        const entries = fs.readdirSync(skillPath, { withFileTypes: true, recursive: false });
        files = entries.map(e => ({
          name: e.name,
          type: e.isDirectory() ? 'dir' : 'file',
        }));
      } catch (_) {}

      // 检查是否已安装到 CC 工作目录
      const installedPath = path.join(workdir, '.claude', 'skills', name);
      const installed = fs.existsSync(installedPath);

      console.log(`[Skill] Detail: ${name} | source: ${source} | installed: ${installed}`);
      return {
        success: true,
        name,
        source,
        installed,
        path: skillPath,
        skillMdContent,
        metadata,
        files,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register, getSkillsDir };
