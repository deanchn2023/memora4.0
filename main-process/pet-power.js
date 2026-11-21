'use strict';

/**
 * PetPower —— 桌宠定时睡眠（macOS）
 *
 * 只做一件事：到点调用系统「睡眠」。不提供关机，避免数据丢失与额外授权风险。
 * 边界：倒计时、持久化截止时间、取消；不涉及任何业务数据。
 *
 * deps:
 *  - getSetting(key) / setSetting(key, value)
 *  - bubble(text) 可选：桌宠气泡提示（失败静默）
 */

const { execFile } = require('child_process');
const { Notification } = require('electron');

const STORE_KEY = 'pet.sleepAt';
const MAX_MINUTES = 12 * 60;

/** 只接受未来的截止时间；非法/过期一律视为无任务 */
function normalizeJob(raw) {
  if (!raw) return null;
  const deadline = Number(raw.deadline);
  if (!Number.isFinite(deadline) || deadline <= Date.now()) return null;
  return { deadline, armedAt: Number(raw.armedAt) || Date.now() };
}

/** 执行系统睡眠（AppleScript 走 System Events，首次会请求「自动化」授权） */
function sleepSystem() {
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-e', 'tell application "System Events" to sleep'], { timeout: 15000 }, (err, _stdout, stderr) => {
      resolve({ ok: !err, error: err ? String(stderr || err.message).trim() : '' });
    });
  });
}

function notify(title, body) {
  try {
    new Notification({ title, body }).show();
  } catch (_) {}
}

/** 剩余时长的人类可读文案 */
function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(Number(ms) / 60000));
  if (total >= 60) {
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  }
  return `${total || 1} 分钟`;
}

function createPetPower(deps) {
  const getSetting = deps && deps.getSetting;
  const setSetting = deps && deps.setSetting;
  const bubble = deps && deps.bubble;

  let timer = null;
  let job = normalizeJob(typeof getSetting === 'function' ? getSetting(STORE_KEY) : null);

  function persist(next) {
    job = next;
    if (typeof setSetting === 'function') setSetting(STORE_KEY, next);
  }

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function say(text) {
    try { if (typeof bubble === 'function') bubble(text); } catch (_) {}
  }

  function arm() {
    clearTimer();
    if (!job) return;
    timer = setTimeout(tick, Math.max(0, job.deadline - Date.now()));
  }

  async function tick() {
    timer = null;
    if (!job) return;
    if (job.deadline > Date.now()) {
      arm();
      return;
    }
    persist(null);
    say('时间到了，进入睡眠');
    const result = await sleepSystem();
    if (!result.ok) {
      notify('定时睡眠执行失败', result.error || '请在「系统设置 → 隐私与安全性 → 自动化」中允许 Memora 控制 System Events');
    }
  }

  function schedule(minutes) {
    const raw = Number(minutes);
    if (!Number.isFinite(raw) || raw <= 0) return status();
    const mins = Math.min(MAX_MINUTES, Math.max(1, Math.round(raw)));
    const now = Date.now();
    persist({ deadline: now + mins * 60000, armedAt: now });
    arm();
    const label = mins >= 60 && mins % 60 === 0 ? `${mins / 60} 小时` : `${mins} 分钟`;
    say(`${label}后睡眠`);
    notify('Memora 定时睡眠已设置', `${label}后进入睡眠，可在桌宠右键菜单取消`);
    return status();
  }

  function cancel() {
    const wasActive = !!job;
    clearTimer();
    persist(null);
    if (wasActive) say('已取消定时睡眠');
    return status();
  }

  function status() {
    if (!job) return { active: false };
    return { active: true, deadline: job.deadline, remainingMs: Math.max(0, job.deadline - Date.now()) };
  }

  // 启动恢复：仅恢复仍有效（未过期）的定时；过期任务直接清理，避免启动即睡眠
  if (job) arm();

  function destroy() {
    clearTimer();
  }

  return { schedule, cancel, status, destroy };
}

module.exports = { createPetPower, formatRemaining };
