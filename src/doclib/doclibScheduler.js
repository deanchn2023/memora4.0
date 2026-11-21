// ============================================================
// doclibScheduler.js — 定时扫描调度器（主进程）
//
// 按 doclib config.schedule（enabled / times，每日多时段）：
//   到点 → runPipeline（全量扫描 + hash 变更检测）
//         有变更 → 系统通知（含变更文件名）
// 匹配逻辑：仅在配置的整点分钟触发（避免应用晚启动时补发旧时段）。
// 提供 IPC：doclib:scheduler-tick（立即评估一次）/ scheduler-status。
// ============================================================

const { app, ipcMain, Notification } = require('electron');
const doclibIPC = require('./doclib-ipc');

const state = {
  started: false,
  timer: null,
  day: '',          // 当天日期串（YYYY-MM-DD），跨天清空 fired
  fired: new Set(), // 已触发的 "<day> <HH:MM>"
  last: null,       // 最近一次 pipeline 结果
};

function todayStr(d = new Date()) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + mm + '-' + dd;
}

function hhmm(d = new Date()) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function notify(changedCount, changed) {
  try {
    if (!Notification.isSupported()) return;
    const names = (changed || []).slice(0, 3).map(c => c.name).join(', ');
    const n = new Notification({
      title: 'Memora · ' + changedCount + ' file change' + (changedCount > 1 ? 's' : ''),
      body: names + (changed.length > 3 ? ' …' : ''),
      silent: false,
    });
    n.show();
  } catch (e) { /* 通知不可用时静默 */ }
}

/** 评估当前分钟是否应触发；force=true 时立即执行一次 pipeline（测试/手动） */
async function evaluate(force = false) {
  const now = new Date();
  const day = todayStr(now);
  if (day !== state.day) { state.day = day; state.fired = new Set(); }

  const store = doclibIPC.getStoreInstance();
  const cfg = store.getConfig() || {};
  const schedule = cfg.schedule || {};

  if (force) {
    const result = await doclibIPC.runPipeline();
    state.last = { ...result, forced: true, at: new Date().toISOString() };
    if (result.changedCount > 0) notify(result.changedCount, result.changed);
    return state.last;
  }

  if (!schedule.enabled) return null;
  const times = Array.isArray(schedule.times) ? schedule.times : [];
  const cur = hhmm(now);
  let ran = false;
  for (const t of times) {
    if (t !== cur) continue;
    const key = day + ' ' + t;
    if (state.fired.has(key)) continue;
    state.fired.add(key);
    const result = await doclibIPC.runPipeline();
    state.last = { ...result, slot: t, at: new Date().toISOString() };
    if (result.changedCount > 0) notify(result.changedCount, result.changed);
    ran = true;
  }
  return ran;
}

function start() {
  if (state.started) return;
  state.started = true;
  state.day = todayStr();
  state.timer = setInterval(() => { evaluate(false).catch(() => {}); }, 30 * 1000);
  if (app.unref) { /* keep timer unref? no, app lifecycle owns it */ }

  ipcMain.handle('doclib:scheduler-tick', async () => {
    try { return { ok: true, data: await evaluate(true) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('doclib:scheduler-status', async () => ({
    started: state.started,
    day: state.day,
    firedToday: [...state.fired].map(k => k.replace(state.day + ' ', '')),
    schedule: doclibIPC.getStoreInstance().getConfig()?.schedule || null,
    last: state.last,
  }));
}

module.exports = { start, evaluate };
