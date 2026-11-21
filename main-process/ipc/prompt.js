// ============================================================
// prompt.js - Prompt 文件管理 / 变量预览 / Prompt 优化器 IPC 收敛层（主进程）
//
// prompt:* 与 optimizer:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：
//   { getPromptDir, loadProfile, getAPIConfig, getScriptPath }
// 注意：
//   1. PROMPT_DIR 为 main.js 顶层 const（userData/prompts），模板加载等主流程共用，
//      定义保留在 main.js，本模块经 getter 取用。
//   2. 内置出厂 Prompt 位于应用根目录 prompts/，本文件深度 main-process/ipc/，
//      相对路径为 ../../prompts。
//   3. optimizer:run 以 ELECTRON_RUN_AS_NODE 子进程方式运行 scripts/prompt_optimizer.js。
// ============================================================
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

let ctx = {};

function getPromptDir() { return ctx.getPromptDir(); }
function loadProfile() { return ctx.loadProfile(); }
function getAPIConfig() { return ctx.getAPIConfig(); }
function getScriptPath(relativePath) { return ctx.getScriptPath(relativePath); }

// 可在 Prompt 管理器中列出/编辑的内置文件元数据
const PROMPT_META = [
  { file: 'task_recognition_v2.0.md', name: '任务识别 v2.0 (单体/降级)', icon: '📋', desc: '从剪贴板/输入文本识别待办事项（单体 Prompt，拆分模式降级时使用）', used_in: '剪贴板检测降级 + AI任务分析' },
  { file: 'clipboard_classify.md', name: '剪贴板意图分类 (L1)', icon: '🏷️', desc: 'Level 1 轻量意图分类，判断 chat/task/info/question，决定后续路由', used_in: '剪贴板检测 Level 1（高频）' },
  { file: 'clipboard_task_create.md', name: '任务创建 (L2a)', icon: '✅', desc: 'Level 2a 任务详情提取：时间解析/SMART/优先级/周期性', used_in: '剪贴板检测 Level 2a（L1判定为task时）' },
  { file: 'clipboard_info_extract.md', name: '信息提取+记忆提炼 (L2b)', icon: '📝', desc: 'Level 2b 有效信息提取+结构化记忆提炼：标题/分类/SMART/人物/主题/关键观点/实体/情感/重要性/TTL（合并 memory_extraction_v2.0 功能）', used_in: '剪贴板检测 Level 2b（L1判定为info时）' },
  { file: 'clipboard_recommend.md', name: '推荐分类 (L2c)', icon: '💡', desc: 'Level 2c 推荐意图分类：疑问/技术问题/求证', used_in: '剪贴板检测 Level 2c（L1判定为question时）' },
  { file: 'memory_extraction_v2.0.md', name: '记忆提取 v2.0 (降级备选)', icon: '🧠', desc: '从文本中提取结构化记忆（人物/主题/关键观点/实体/SMART/TTL等）。⚠️ v3.1 起已合并到 L2b (clipboard_info_extract.md)，本文件仅在拆分模式降级时作为独立 AI 调用使用', used_in: '剪贴板记忆提取（降级模式独立调用）' },
  { file: 'priority_agent.md', name: '优先级规划 Agent', icon: '🎯', desc: '今日排程和任务优先级排序，生成 Top 5 和时间分配建议', used_in: 'Agent 对话（今日排程/优先级）' },
  { file: 'knowledge_agent.md', name: '知识梳理 Agent', icon: '📚', desc: '笔记聚类、重复检测和知识整理，发现主题和关联', used_in: 'Agent 对话（整理笔记/知识梳理）' },
  { file: 'memory_agent.md', name: '记忆整理 Agent', icon: '🔄', desc: '记忆晋升/降级/淘汰/合并建议，保持记忆系统健康', used_in: 'Agent 对话（整理记忆/记忆管理）' },
  { file: 'report_agent.md', name: '日报周报 Agent', icon: '📊', desc: '生成工作日报和周报，总结完成/待办/洞察和明日计划', used_in: 'Agent 对话（生成日报/周报）' },
  { file: 'chat_agent.md', name: '通用对话 Agent', icon: '💬', desc: '日常聊天和通用问答，作为其他 Agent 的兜底', used_in: 'Agent 对话（通用聊天）' },
];

function register(deps) {
  ctx = deps || {};

  ipcMain.handle('prompt:list-files', async () => {
    return PROMPT_META.map(m => {
      const filePath = path.join(getPromptDir(), m.file);
      let exists = false, size = 0, modifiedAt = null;
      try {
        const stat = fs.statSync(filePath);
        exists = true; size = stat.size; modifiedAt = stat.mtime.toISOString();
      } catch {}
      return { ...m, exists, size, modifiedAt };
    });
  });

  ipcMain.handle('prompt:read-file', async (_, filename) => {
    // 安全检查：只允许读取 prompts/ 目录下的 .md 文件
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许读取 .md 文件' };
    const filePath = path.join(getPromptDir(), safeName);
    if (!filePath.startsWith(getPromptDir())) return { success: false, error: '路径非法' };
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return { success: true, content, filename: safeName };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('prompt:write-file', async (_, filename, content) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许写入 .md 文件' };
    // 支持主目录和 candidates 子目录
    let filePath = path.join(getPromptDir(), safeName);
    if (!fs.existsSync(filePath)) {
      const candPath = path.join(getPromptDir(), 'candidates', safeName);
      if (fs.existsSync(candPath)) filePath = candPath;
    }
    if (!filePath.startsWith(getPromptDir())) return { success: false, error: '路径非法' };
    try {
      // 先备份
      const backupDir = path.join(getPromptDir(), 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(filePath)) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(filePath, path.join(backupDir, `${safeName}.${ts}.bak`));
      }
      fs.writeFileSync(filePath, content, 'utf8');
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('prompt:reset-file', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许重置 .md 文件' };
    const filePath = path.join(getPromptDir(), safeName);
    try {
      // 从备份恢复，或者删除文件让系统重新生成
      const backupDir = path.join(getPromptDir(), 'backups');
      if (fs.existsSync(backupDir)) {
        const backups = fs.readdirSync(backupDir)
          .filter(f => f.startsWith(safeName) && f.endsWith('.bak'))
          .sort();
        if (backups.length > 0) {
          fs.copyFileSync(path.join(backupDir, backups[0]), filePath);
          return { success: true, method: 'backup', backupFile: backups[0] };
        }
      }
      return { success: false, error: '无备份文件可恢复，请手动编辑或重新下载' };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 列出指定 Prompt 的所有备份版本
  ipcMain.handle('prompt:list-backups', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许 .md 文件' };
    try {
      const backupDir = path.join(getPromptDir(), 'backups');
      if (!fs.existsSync(backupDir)) return { success: true, backups: [] };
      
      const backups = fs.readdirSync(backupDir)
        .filter(f => f.startsWith(safeName) && f.endsWith('.bak'))
        .sort()
        .reverse() // 最新的排前面
        .map(f => {
          // 从文件名提取时间戳：task_recognition_v2.0.md.2025-01-15T03-00-00-000Z.bak
          const tsMatch = f.match(/\.(\d{4}-\d{2}-\d{2}T[\d-]+Z)\.bak$/);
          const timestamp = tsMatch ? tsMatch[1].replace(/-/g, (m, i) => i > 10 ? ':' : m) : '';
          const stat = fs.statSync(path.join(backupDir, f));
          return {
            filename: f,
            timestamp,
            size: stat.size,
            date: stat.mtime.toISOString()
          };
        });
      return { success: true, backups };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 恢复到指定备份版本
  ipcMain.handle('prompt:restore-backup', async (_, filename, backupFilename) => {
    const safeName = path.basename(filename);
    const safeBackup = path.basename(backupFilename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许 .md 文件' };
    try {
      const filePath = path.join(getPromptDir(), safeName);
      const backupPath = path.join(getPromptDir(), 'backups', safeBackup);
      if (!fs.existsSync(backupPath)) return { success: false, error: '备份文件不存在' };
      
      // 先备份当前版本
      const backupDir = path.join(getPromptDir(), 'backups');
      if (fs.existsSync(filePath)) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(filePath, path.join(backupDir, `${safeName}.${ts}.bak`));
      }
      
      // 恢复指定备份
      fs.copyFileSync(backupPath, filePath);
      return { success: true, restoredFrom: safeBackup };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 初始化为内置 Prompt（重置到出厂设置）
  ipcMain.handle('prompt:reset-to-builtin', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许 .md 文件' };
    try {
      const builtinPath = path.join(__dirname, '..', '..', 'prompts', safeName);
      if (!fs.existsSync(builtinPath)) return { success: false, error: '内置 Prompt 文件不存在' };
      
      const filePath = path.join(getPromptDir(), safeName);
      // 先备份当前版本
      const backupDir = path.join(getPromptDir(), 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(filePath)) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(filePath, path.join(backupDir, `${safeName}.${ts}.bak`));
      }
      
      // 复制内置版本
      fs.copyFileSync(builtinPath, filePath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('prompt:download-file', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许下载 .md 文件' };
    const filePath = path.join(getPromptDir(), safeName);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return { success: true, content, filename: safeName };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('prompt:upload-file', async (_, filename, content) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许上传 .md 文件' };
    const filePath = path.join(getPromptDir(), safeName);
    if (!filePath.startsWith(getPromptDir())) return { success: false, error: '路径非法' };
    try {
      // 备份旧文件
      const backupDir = path.join(getPromptDir(), 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(filePath)) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(filePath, path.join(backupDir, `${safeName}.${ts}.bak`));
      }
      fs.writeFileSync(filePath, content, 'utf8');
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // === Prompt 变量预览 IPC ===
  ipcMain.handle('prompt:get-variables', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许读取 .md 文件' };
    const filePath = path.join(getPromptDir(), safeName);
    if (!fs.existsSync(filePath)) return { success: false, error: '文件不存在' };
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const profile = loadProfile();
      // 提取模板中用到的变量
      const varRegex = /\{\{(#each\s+)?(#if\s+)?([a-zA-Z0-9_.]+)\}\}/g;
      const vars = new Set();
      let match;
      while ((match = varRegex.exec(content)) !== null) {
        if (match[3] && !match[3].startsWith('@') && match[3] !== 'this' && match[3] !== 'else') {
          vars.add(match[3]);
        }
      }
      // 每个变量标记来源
      const varInfo = [...vars].map(v => {
        let source = 'auto'; // auto = 自动填充, profile = 来自画像, custom = 可自定义
        let currentValue = null;
        let label = v;
        if (v.startsWith('user_profile.')) {
          source = 'profile';
          const key = v.replace('user_profile.', '');
          currentValue = profile.user?.[key] ?? null;
          const labels = { name: '姓名', english_name: '英文名', role: '角色', industries: '行业' };
          label = labels[key] || key;
        } else if (v === 'current_time') {
          source = 'auto';
          currentValue = new Date().toLocaleString('zh-CN');
          label = '当前时间';
        } else if (v === 'source_meta.app' || v === 'source_meta.type') {
          source = 'auto';
          label = v === 'source_meta.app' ? '来源应用' : '来源类型';
          currentValue = '运行时自动填充';
        } else if (v === 'input_text') {
          source = 'auto';
          label = '输入文本';
          currentValue = '运行时自动填充';
        } else if (['frequent_persons', 'active_projects', 'priority_signals', 'low_priority_signals'].includes(v)) {
          source = 'profile';
          const map = { frequent_persons: '高频人物', active_projects: '活跃项目', priority_signals: '高优先级触发词', low_priority_signals: '低优先级触发词' };
          label = map[v];
          currentValue = profile[v] || profile.preferences?.[v] || [];
        } else if (['positive_examples', 'negative_examples'].includes(v)) {
          source = 'auto';
          label = v === 'positive_examples' ? '正样本（历史）' : '负样本（历史）';
          currentValue = '运行时从反馈日志加载';
        } else if (['tasks', 'tasks_count', 'memories', 'notes', 'entities', 'known_entities'].includes(v)) {
          source = 'auto';
          const map = { tasks: '任务列表', tasks_count: '任务数量', memories: '记忆列表', notes: '笔记列表', entities: '实体列表', known_entities: '已知实体' };
          label = map[v] || v;
          currentValue = '运行时从数据库加载';
        } else if (['report_type', 'completed_tasks', 'completed_count', 'pending_tasks', 'pending_count', 'new_memories', 'new_memories_count', 'feedback_entries', 'weekly_completed', 'pomodoro_count', 'ai_calls'].includes(v)) {
          source = 'auto';
          const map = { report_type: '报告类型', completed_tasks: '已完成任务', completed_count: '完成数量', pending_tasks: '待办任务', pending_count: '待办数量', new_memories: '新记忆', new_memories_count: '新记忆数量', feedback_entries: '反馈日志', weekly_completed: '本周完成', pomodoro_count: '番茄钟数', ai_calls: 'AI调用数' };
          label = map[v] || v;
          currentValue = '运行时自动填充';
        }
        return { name: v, label, source, currentValue };
      });
      return { success: true, variables: varInfo };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // === 优化器历史记录 IPC ===
  ipcMain.handle('optimizer:history', async () => {
    const candidatesDir = path.join(getPromptDir(), 'candidates');
    if (!fs.existsSync(candidatesDir)) return { history: [] };
    try {
      const files = fs.readdirSync(candidatesDir);
      const reports = files.filter(f => f.endsWith('.report.json'));
      const history = reports.map(f => {
        try {
          const report = JSON.parse(fs.readFileSync(path.join(candidatesDir, f), 'utf8'));
          report.reportFile = f;
          report.promptFile = f.replace('.report.json', '.md');
          return report;
        } catch { return null; }
      }).filter(Boolean).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      return { history };
    } catch (e) {
      return { history: [], error: e.message };
    }
  });

  ipcMain.handle('optimizer:read-report', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.report.json')) return { success: false, error: '只允许读取 .report.json 文件' };
    const filePath = path.join(getPromptDir(), 'candidates', safeName);
    try {
      const report = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return { success: true, report };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('optimizer:read-candidate', async (_, filename) => {
    const safeName = path.basename(filename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许读取 .md 文件' };
    const filePath = path.join(getPromptDir(), 'candidates', safeName);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return { success: true, content };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('optimizer:apply-to-main', async (_, candidateFilename) => {
    const safeName = path.basename(candidateFilename);
    if (!safeName.endsWith('.md')) return { success: false, error: '只允许 .md 文件' };
    const candidatePath = path.join(getPromptDir(), 'candidates', safeName);
    if (!fs.existsSync(candidatePath)) return { success: false, error: '候选文件不存在' };
    try {
      // 从文件名提取模块名
      const moduleName = safeName.split('_').slice(0, -1).join('_') || 'task_recognition';
      const targetPath = path.join(getPromptDir(), `${moduleName}_v2.0.md`);
      // 备份
      const backupDir = path.join(getPromptDir(), 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(targetPath)) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(targetPath, path.join(backupDir, `${moduleName}_v2.0.md.${ts}.bak`));
      }
      // 复制候选到主文件
      fs.copyFileSync(candidatePath, targetPath);
      return { success: true, module: moduleName, targetFile: `${moduleName}_v2.0.md` };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // === Phase 3: Prompt 优化器 IPC ===
  ipcMain.handle('optimizer:list-candidates', async () => {
    const candidatesDir = path.join(getPromptDir(), 'candidates');
    if (!fs.existsSync(candidatesDir)) return { candidates: [] };
    try {
      const files = fs.readdirSync(candidatesDir).filter(f => f.endsWith('.md'));
      const reports = fs.readdirSync(candidatesDir).filter(f => f.endsWith('.report.json'));
      return {
        candidates: files.map(f => {
          const name = f.replace('.md', '');
          const reportFile = reports.find(r => r.startsWith(name));
          let report = null;
          if (reportFile) {
            try { report = JSON.parse(fs.readFileSync(path.join(candidatesDir, reportFile), 'utf8')); } catch {}
          }
          return { name, filename: f, report };
        })
      };
    } catch { return { candidates: [] }; }
  });

  ipcMain.handle('optimizer:apply-candidate', async (_, filename) => {
    try {
      const candidatesDir = path.join(getPromptDir(), 'candidates');
      const candidatePath = path.join(candidatesDir, filename);
      if (!fs.existsSync(candidatePath)) return { success: false, error: '候选文件不存在' };

      // 从文件名提取模块名
      const moduleName = filename.split('_').slice(0, -1).join('_') || 'task_recognition';
      const activeLink = path.join(getPromptDir(), `${moduleName}_active.md`);
      if (fs.existsSync(activeLink)) fs.unlinkSync(activeLink);
      fs.symlinkSync(candidatePath, activeLink);
      console.log(`[Optimizer] Active prompt switched to: ${filename}`);
      return { success: true, module: moduleName };
    } catch (error) { return { success: false, error: error.message }; }
  });

  ipcMain.handle('optimizer:run', async (_, options = {}) => {
    try {
      const module = options.module || 'task_recognition';
      const badCases = options.badCases || 30;
      const { spawn } = require('child_process');
      const apiKey = getAPIConfig().apiKey;

      return new Promise((resolve) => {
        // 使用 ELECTRON_RUN_AS_NODE=1 让 Electron 以 Node.js 模式运行，避免启动新窗口
        const nodeBin = process.execPath;
        const scriptPath = getScriptPath('scripts/prompt_optimizer.js');
        const proc = spawn(nodeBin, [
          scriptPath,
          '--module', module,
          '--bad-cases', String(badCases)
        ], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1',
            DEEPSEEK_API_KEY: apiKey,
            MEMORA_DATA_DIR: path.join(app.getPath('userData'), 'feedback'),
            MEMORA_PROMPT_DIR: getPromptDir() }
        });

        let output = '';
        proc.stdout.on('data', d => { output += d.toString(); console.log('[Optimizer]', d.toString().trim()); });
        proc.stderr.on('data', d => { output += d.toString(); });
        proc.on('close', (code) => {
          resolve({ success: code === 0, output: output.substring(output.length - 2000) });
        });
        proc.on('error', (err) => { resolve({ success: false, error: err.message }); });
      });
    } catch (error) { return { success: false, error: error.message }; }
  });
}

module.exports = { register };
