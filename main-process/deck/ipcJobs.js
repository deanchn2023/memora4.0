'use strict';

/**
 * Deck 任务相关 IPC（列表/分页/豆包打开/选区重生成）
 */

const path = require('path');
const fs = require('fs');
const { shell } = require('electron');
const session = require('./session');
const workspace = require('../doubao-cli/workspace');

function jobDefs({ store, jobs }) {
  return [
    {
      channel: 'deck:list-jobs',
      fn: (_e, p) => {
        const r = jobs.search({
          keyword: String((p && p.keyword) || ''),
          page: Number(p && p.page) || 0,
          pageSize: Number(p && p.pageSize) || 8
        });
        return { ok: true, ...r };
      }
    },
    {
      channel: 'deck:get-job',
      fn: (_e, p) => {
        const job = jobs.get(String((p && p.id) || ''));
        return job ? { ok: true, job } : { ok: false, error: 'NOT_FOUND' };
      }
    },
    {
      channel: 'deck:cancel-job',
      fn: (_e, p) => jobs.cancel(String((p && p.id) || ''))
    },
    {
      channel: 'deck:open-output',
      fn: async (_e, p) => {
        const id = String((p && p.id) || '');
        const job = store.getJob(id);
        if (!job) return { ok: false, error: 'NOT_FOUND' };
        const version = String((p && p.version) || '');
        let target = '';
        if (version) {
          if (!/^v\d+$/.test(version)) return { ok: false, error: 'BAD_VERSION' };
          const file = path.join(store.jobDir(job.id), 'versions', `${version}.pptx`);
          try {
            if (!fs.statSync(file).isFile()) return { ok: false, error: 'NO_OUTPUT' };
          } catch (_) {
            return { ok: false, error: 'NO_OUTPUT' };
          }
          target = file;
        } else {
          target = store.jobOutputPath(job);
        }
        if (!target) return { ok: false, error: 'NO_OUTPUT' };
        if (p && p.reveal) {
          shell.showItemInFolder(target);
          return { ok: true, path: target };
        }
        const err = await shell.openPath(target);
        return err ? { ok: false, error: 'OPEN_FAILED', message: err } : { ok: true, path: target };
      }
    },
    {
      channel: 'deck:open-in-doubao',
      fn: async (_e, p) => {
        const job = store.getJob(String((p && p.id) || ''));
        if (!job) return { ok: false, error: 'NOT_FOUND' };
        let sid = String(job.doubaoSessionId || '');
        if (!sid && job.agentTaskDir) sid = session.readFromTaskDir(job.agentTaskDir);
        if (!sid && job.agentTaskId) {
          const dir = workspace.findTaskDir(job.agentTaskId);
          if (dir) sid = session.readFromTaskDir(dir);
        }
        if (!sid) return { ok: false, error: 'NO_SESSION' };
        if (sid !== job.doubaoSessionId) {
          job.doubaoSessionId = sid;
          try { store.saveJob(job); } catch (_) { /* 落盘失败不阻断打开 */ }
        }
        const url = session.deepLink(sid);
        try {
          await shell.openExternal(url);
        } catch (e) {
          return { ok: false, error: 'OPEN_FAILED', message: e.message };
        }
        return { ok: true, sessionId: sid, url };
      }
    },
    {
      channel: 'deck:regenerate-pages',
      fn: (_e, p) => {
        const base = store.getJob(String((p && p.baseJobId) || ''));
        if (!base) return { ok: false, error: 'NOT_FOUND' };
        if (base.type !== 'generate' || base.status !== 'done') return { ok: false, error: 'NOT_DONE' };
        const pages = [...new Set((Array.isArray(p && p.pages) ? p.pages : [])
          .map((n) => Math.round(Number(n)))
          .filter((n) => Number.isFinite(n) && n >= 1 && n <= 30))]
          .sort((a, b) => a - b)
          .slice(0, 30);
        if (!pages.length) return { ok: false, error: 'NO_PAGES' };
        return jobs.revise(base.id, pages, String((p && p.note) || '').trim().slice(0, 500));
      }
    }
  ];
}

module.exports = { jobDefs };
