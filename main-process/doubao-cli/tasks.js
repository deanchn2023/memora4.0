'use strict';

/**
 * 豆包 CLI 任务档案读写（纯 Node）
 *
 * 任务目录结构见 workspace.js。所有文本落盘都有上限，避免异常输出撑爆磁盘。
 */

const fs = require('fs');
const path = require('path');

const MAX_STDOUT = 2 * 1024 * 1024;
const MAX_STDERR = 512 * 1024;
const EXCERPT = 4000;

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function cap(text, max) {
  const s = String(text || '');
  if (s.length <= max) return { text: s, truncated: false };
  return { text: s.slice(0, max) + '\n\n[truncated]', truncated: true };
}

function writeRecord(dir, record) {
  writeJson(path.join(dir, 'task.json'), record);
}

function readRecord(dir) {
  return readJson(path.join(dir, 'task.json'));
}

function writePrompt(dir, prompt) {
  fs.writeFileSync(path.join(dir, 'prompt.md'), String(prompt || ''));
}

function writeArtifacts(dir, items) {
  writeJson(path.join(dir, 'artifacts.json'), items || []);
}

function readArtifacts(dir) {
  return readJson(path.join(dir, 'artifacts.json')) || [];
}

/** stdout / stderr 落盘，返回是否截断 */
function writeOutputs(dir, stdout, stderr) {
  const out = cap(stdout, MAX_STDOUT);
  const err = cap(stderr, MAX_STDERR);
  fs.writeFileSync(path.join(dir, 'output.md'), out.text);
  fs.writeFileSync(path.join(dir, 'stderr.log'), err.text);
  return { stdoutTruncated: out.truncated, stderrTruncated: err.truncated };
}

function writeSummary(dir, record, artifacts) {
  const items = (artifacts || []).slice(0, 100);
  const lines = [
    '# ' + (record.title || record.id),
    '',
    '- 任务 ID: ' + record.id,
    '- 状态: ' + record.status,
    '- 创建: ' + (record.createdAt || '-'),
    '- 结束: ' + (record.finishedAt || '-'),
    '- 模型: ' + (record.model || '默认'),
    '- 权限: ' + (record.permissionMode || '-'),
    '- 退出码: ' + (record.exitCode == null ? '-' : record.exitCode),
    '- 工作区: ' + (record.cwd || record.workspaceDir || '-'),
    '',
    '## 用户附件',
    '',
  ];
  const attachments = Array.isArray(record.attachments) ? record.attachments : [];
  if (attachments.length) {
    for (const a of attachments) lines.push(`- ${a.name} → ${a.rel} (${a.size} B)`);
  } else {
    lines.push('- 无');
  }
  lines.push(
    '',
    '## 提示词',
    '',
    String(record.prompt || '').slice(0, EXCERPT),
    '',
    '## 输出摘要',
    '',
    String(record.outputExcerpt || '').slice(0, EXCERPT),
    '',
    '## 产物',
    '',
  );
  if (items.length) {
    for (const a of items) {
      if (a.external && a.url) lines.push(`- ${a.rel} → ${a.url}`);
      else lines.push(`- ${a.rel} (${a.size} B)`);
    }
  } else {
    lines.push('- 无');
  }
  lines.push('', '## 关联文件', '', '- 输出全文: output.md', '- 错误日志: stderr.log', '- 产物清单: artifacts.json');
  fs.writeFileSync(path.join(dir, 'summary.md'), lines.join('\n'));
}

/** 读取任务输出与错误日志（带截断，供面板实时展示） */
function readOutputs(dir, limit = EXCERPT) {
  const read = (file) => {
    try { return fs.readFileSync(path.join(dir, file), 'utf8'); } catch (e) { return ''; }
  };
  return {
    output: cap(read('output.md'), limit).text,
    stderr: cap(read('stderr.log'), limit).text,
  };
}

/** 读取任务列表（新→旧） */
function listRecords(dirs) {
  const out = [];
  for (const dir of dirs || []) {
    const rec = readRecord(dir);
    if (!rec) continue;
    out.push({
      id: rec.id,
      title: rec.title,
      status: rec.status,
      source: rec.source || 'cli',
      sessionId: rec.sessionId || null,
      createdAt: rec.createdAt,
      finishedAt: rec.finishedAt,
      durationMs: rec.durationMs,
      exitCode: rec.exitCode,
      archived: !!rec.archived,
      hidden: !!rec.hidden,
      artifactsCount: rec.artifactsCount || 0,
      attachmentsCount: Array.isArray(rec.attachments) ? rec.attachments.length : 0,
      error: rec.error || null,
      approvalQuestion: rec.approvalQuestion || null,
      taskDir: dir,
    });
  }
  return out;
}

module.exports = {
  writeRecord,
  readRecord,
  writePrompt,
  writeOutputs,
  writeArtifacts,
  readArtifacts,
  writeSummary,
  readOutputs,
  listRecords,
};
