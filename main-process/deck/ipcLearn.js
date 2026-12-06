'use strict';

/**
 * 持续学习 IPC（deck:* learning）
 */

const fs = require('fs');
const path = require('path');
const { dialog, shell } = require('electron');

const MAX_PPTX_BYTES = 120 * 1024 * 1024;

function learnDefs({ store, jobs, getMainWindow, defaultSkillOf }) {
  return [
    {
      channel: 'deck:pick-learning-target',
      fn: async () => {
        const win = getMainWindow && getMainWindow();
        const r = await dialog.showOpenDialog(win || undefined, {
          title: '选择人工纠正后的目标 PPTX',
          buttonLabel: '作为学习目标',
          properties: ['openFile'],
          filters: [{ name: 'PowerPoint', extensions: ['pptx'] }]
        });
        if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: true, canceled: true };
        const file = r.filePaths[0];
        try {
          const st = fs.statSync(file);
          if (!st.isFile()) return { ok: false, error: 'NOT_FILE' };
          if (st.size > MAX_PPTX_BYTES) return { ok: false, error: 'FILE_TOO_LARGE', message: '目标文件不能超过 120MB' };
          return { ok: true, path: file, name: path.basename(file), size: st.size };
        } catch (e) {
          return { ok: false, error: 'STAT_FAILED', message: e.message };
        }
      }
    },
    {
      channel: 'deck:start-learning',
      fn: (_e, p) => {
        const jobId = String((p && p.jobId) || '');
        if (!jobId) return { ok: false, error: 'NO_JOB' };
        const job = store.getJob(jobId);
        if (!job) return { ok: false, error: 'NOT_FOUND' };
        const skillName = String((p && p.skillName) || '').trim() || job.skill || defaultSkillOf() || '';
        return jobs.startLearning(jobId, {
          targetPath: String((p && p.targetPath) || ''),
          targetVersion: String((p && p.targetVersion) || ''),
          maxRounds: p && p.maxRounds,
          targetScore: p && p.targetScore,
          skillName
        });
      }
    },
    {
      channel: 'deck:continue-learning',
      fn: (_e, p) => {
        const jobId = String((p && p.jobId) || '');
        if (!jobId) return { ok: false, error: 'NO_JOB' };
        return jobs.continueLearning(jobId, {
          guidance: p && p.guidance,
          autoContinue: !!(p && p.autoContinue)
        });
      }
    },
    {
      channel: 'deck:stop-learning',
      fn: (_e, p) => jobs.stopLearning(String((p && p.jobId) || ''))
    },
    {
      channel: 'deck:open-learning-log',
      fn: async (_e, p) => {
        const job = store.getJob(String((p && p.jobId) || ''));
        const file = job && job.learning && job.learning.logPath;
        if (!file || !fs.existsSync(file)) return { ok: false, error: 'NO_LOG' };
        const err = await shell.openPath(file);
        return err ? { ok: false, error: 'OPEN_FAILED', message: err } : { ok: true };
      }
    }
  ];
}

module.exports = { learnDefs };
