// 小忆「状态巡演」开发工具：通过 CDP 驱动运行中的宠物窗，
// 依次展示 13 种任务状态形象（idle/focus/thinking/connecting/working/speaking/
// asking/error/subagent/notify/happy/drag/sleep）并逐态截图。
//
// 用法（先以远程调试端口启动一个隔离实例）：
//   env -u ELECTRON_FORCE_IS_PACKAGED \
//     ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . \
//     --no-sandbox --user-data-dir=/tmp/pet-demo --remote-debugging-port=9357
//   node pet/state-demo.mjs 9357
//
// 零侵入：不改产品代码，DOM/CSS 操作与 pet.js renderState 完全一致。
import WebSocket from '../node_modules/ws/index.js';
import fs from 'node:fs';

const PORT = Number(process.argv[2] || 9356);
const OUT_DIR = process.argv[3] || '/tmp';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target = null;
for (let i = 0; i < 30; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(3000) })).json();
    target = list.find((t) => /pet\/pet\.html/.test(t.url || ''));
    if (target) break;
  } catch (_) {}
  await sleep(1000);
}
if (!target) { console.error('未找到宠物窗（pet/pet.html），确认实例已启动且调试端口正确'); process.exit(1); }
console.log('已连接宠物窗：', target.title);

const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => {
  const mid = ++id;
  const p = new Promise((res) => pending.set(mid, res));
  const timer = new Promise((_, rej) => setTimeout(() => rej(new Error(`CDP ${method} 超时`)), 10000));
  ws.send(JSON.stringify({ id: mid, method, params }));
  return Promise.race([p, timer]);
};
await Promise.race([
  new Promise((r) => ws.on('open', r)),
  new Promise((_, rej) => setTimeout(() => rej(new Error('WebSocket 连接超时')), 8000)),
]);
await send('Runtime.enable');
await send('Page.enable');

const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  if (r.result && r.result.exceptionDetails) console.log('  ! eval exception', JSON.stringify(r.result.exceptionDetails).slice(0, 200));
  return r.result && r.result.result ? r.result.result.value : undefined;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR.replace(/\/$/, '')}/pet-demo-${name}.png`;
  fs.writeFileSync(p, Buffer.from(r.result.data, 'base64'));
  console.log('  截图 ->', p);
};

// 复刻 renderState：持续态
function setBase(state) {
  return `(function(){
    var st=document.getElementById('stage'),cat=document.getElementById('cat'),
        sp=document.getElementById('sprite'),zz=document.getElementById('zzz'),bb=document.getElementById('bubble');
    st.classList.remove('flash-notify','flash-happy');
    cat.classList.remove('dragging');
    st.dataset.state='${state}';
    sp.setAttribute('src','assets/pet-${state}.png');
    zz.classList.toggle('hidden','${state}'!=='sleep');
    bb.classList.remove('show','near'); bb.classList.add('hidden');
  })()`;
}
// 复刻 renderState：瞬时态（一次性动画 + 气泡），底层持续态保持 idle
function setFlash(type, text) {
  return `(function(){
    var st=document.getElementById('stage'),cat=document.getElementById('cat'),
        sp=document.getElementById('sprite'),bb=document.getElementById('bubble');
    cat.classList.remove('dragging');
    st.dataset.state='idle';
    sp.setAttribute('src','assets/pet-${type}.png');
    st.classList.remove('flash-notify','flash-happy');
    void st.offsetWidth;
    st.classList.add('flash-${type}');
    bb.textContent=${JSON.stringify(text)};
    bb.classList.remove('hidden'); bb.classList.add('show','near');
  })()`;
}
// 拖拽态：data-state=drag、猫身 idle 图 + .dragging 倾斜
function setDrag() {
  return `(function(){
    var st=document.getElementById('stage'),cat=document.getElementById('cat'),
        sp=document.getElementById('sprite'),bb=document.getElementById('bubble');
    st.classList.remove('flash-notify','flash-happy');
    st.dataset.state='drag';
    sp.setAttribute('src','assets/pet-idle.png');
    cat.classList.add('dragging');
    bb.classList.remove('show','near'); bb.classList.add('hidden');
  })()`;
}

const steps = [
  { name: '1-idle',       label: '空闲 idle —— 安静呼吸',                    hold: 3000, apply: () => setBase('idle') },
  { name: '2-focus',      label: '专注 focus —— 番茄钟/工作中，慢呼吸',       hold: 4200, apply: () => setBase('focus') },
  { name: '3-thinking',   label: '思考 thinking —— dsh 推理/语音识别中，歪头', hold: 4200, apply: () => setBase('thinking') },
  { name: '4-connecting', label: '连接中 connecting —— dsh 启动握手，上浮呼吸', hold: 2800, apply: () => setBase('connecting') },
  { name: '5-working',    label: '工具执行 working —— 调用工具，前倾敲爪',     hold: 2400, apply: () => setBase('working') },
  { name: '6-speaking',   label: '输出回答 speaking —— 流式输出，轻弹',        hold: 2600, apply: () => setBase('speaking') },
  { name: '7-asking',     label: '等待授权 asking —— 举爪 STOP，等确认',       hold: 2800, apply: () => setBase('asking') },
  { name: '8-error',      label: '出错 error —— 扶额警示，轻颤',             hold: 2200, apply: () => setBase('error') },
  { name: '9-subagent',   label: '子代理 subagent —— 派出分身，左右摇摆',      hold: 2200, apply: () => setBase('subagent') },
  { name: '10-notify',    label: '提醒 notify —— 新待办/日历提醒（一次性摇摆）', hold: 1800, shotAt: 350, apply: () => setFlash('notify', '新待办：写周报') },
  { name: '11-happy',     label: '开心 happy —— 完成待办/已记下（一次性跳跃）', hold: 1800, shotAt: 350, apply: () => setFlash('happy', '完成一个待办，真棒') },
  { name: '12-drag',      label: '拖拽 drag —— 被抓起时倾斜',              hold: 3500, apply: () => setDrag() },
  { name: '13-sleep',     label: '睡眠 sleep —— 长时间空闲，静止 + Zzz',     hold: 4500, apply: () => setBase('sleep') },
];

for (const s of steps) {
  console.log('▶', s.label);
  await ev(s.apply());
  if (s.shotAt) await sleep(s.shotAt);
  await shot(s.name);
  if (s.shotAt) await sleep(s.hold - s.shotAt); else await sleep(s.hold);
}

// 收尾：回到安静 idle
console.log('▶ 巡演结束，回到 idle');
await ev(setBase('idle'));
await sleep(800);
await shot('14-idle-restored');

ws.close();
process.exit(0);
