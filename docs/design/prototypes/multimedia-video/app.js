/* 忆境 Memora · 多媒体 UI 稿交互（Deck + 视频 / Code2Video） */
(function () {
  'use strict';

  const S = {
    media: 'deck',
    screen: 'list',
    step: 1,
    maxStep: 1,
    mode: 'guided',
    qIndex: 0,
    answers: {},
    concept: 'A',
    samplePlaying: false,
    sampleProgress: 0,
    feedback: {},
    assets: [],
    assetRunning: false,
    assetDone: false,
    budget: 0,
    messages: [],
    sampleTimer: null
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function toast(text) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    wrap.appendChild(el);
    setTimeout(() => { try { wrap.removeChild(el); } catch (e) { /* ignore */ } }, 2400);
  }

  function resetStudio() {
    S.step = 1; S.maxStep = 1; S.qIndex = 0; S.answers = {}; S.concept = 'A';
    S.samplePlaying = false; S.sampleProgress = 0; S.feedback = {};
    S.assets = ASSETS.map((a) => Object.assign({}, a, { status: 'pending' }));
    S.assetRunning = false; S.assetDone = false; S.budget = 0;
    S.messages = [];
    if (S.sampleTimer) { clearInterval(S.sampleTimer); S.sampleTimer = null; }
  }

  function enterStudio(preset) {
    resetStudio();
    S.screen = 'studio';
    if (preset === 'v1') {
      S.step = 5; S.maxStep = 5;
      S.assets = ASSETS.map((a, i) => Object.assign({}, a, { status: i < 4 ? 'done' : 'pending' }));
      S.budget = 0.21;
    } else if (preset === 'v2' || preset === 'v4') {
      S.step = 7; S.maxStep = 7; S.assetDone = true; S.budget = 1.28;
      S.assets = ASSETS.map((a) => Object.assign({}, a, { status: 'done' }));
    }
    S.messages = [];
    render();
  }

  function goStep(n) {
    if (n > S.maxStep) return;
    S.step = n;
    S.messages = [];
    render();
    const stage = $('#stage');
    if (stage) stage.scrollTop = 0;
  }

  /* ---------- 页面骨架 ---------- */

  function moduleActionsHtml() {
    if (S.media === 'deck') return '<button class="btn btn-primary" data-act="new-deck">＋ 新建 Deck</button>';
    if (S.screen === 'list') {
      return '<button class="btn btn-secondary" data-act="import-code">导入代码仓库</button>' +
        '<button class="btn btn-primary" data-act="new-video">＋ 新建视频</button>';
    }
    return '<button class="btn btn-secondary" data-act="save-exit">保存并退出</button>' +
      '<button class="btn btn-primary" data-act="export">导出</button>';
  }

  function deckHtml() {
    const stats = [['3', '最近 Deck'], ['2', '进行中'], ['¥18.60', '本月成本']];
    return `<div class="page-scroll"><div class="page">
      <section class="hero">
        <div>
          <div class="eyebrow">Deck · 演示文稿</div>
          <h1>把想法变成可演示的叙事</h1>
          <p>从模板或一句话开始，AI 生成大纲、页面与配图；与视频共用一套品牌资产与素材库。</p>
          <div class="btn-row" style="margin-top:16px">
            <button class="btn btn-primary" data-act="new-deck">＋ 新建 Deck</button>
            <button class="btn btn-secondary" data-act="templates">从模板开始</button>
          </div>
        </div>
        <div class="hero-stats">${stats.map((s) => `<div class="hero-stat"><strong>${s[0]}</strong><span>${s[1]}</span></div>`).join('')}</div>
      </section>
      <div class="deck-layout">
        <div>
          <div class="section-head"><h2>最近 Deck</h2><button data-act="all-decks">查看全部</button></div>
          <div class="deck-list">${DECK_RECENTS.map((d, i) => `
            <div class="deck-card">
              <div class="deck-thumb"></div>
              <div class="deck-info"><div class="deck-title">${esc(d.title)}</div><div class="deck-meta">${esc(d.meta)}</div></div>
              <div class="deck-state">
                <span class="badge ${d.progress === 100 ? 'badge-green' : 'badge-blue'}">${esc(d.status)}</span>
                ${d.progress === 100 ? '' : `<div class="progress mini-progress"><span style="width:${d.progress}%"></span></div>`}
              </div>
            </div>`).join('')}
          </div>
        </div>
        <div>
          <div class="aside-card card">
            <h3 class="aside-title">生成任务</h3>
            ${['AIGC 平台季度复盘 · 生成中', '研发库产品介绍 · 已完成', '座舱评测体系 V2 · 已完成'].map((t, i) => `
              <div class="task-row ${i === 1 || i === 2 ? 'done' : ''}"><span class="task-dot"></span><span>${t}</span></div>`).join('')}
          </div>
          <div class="aside-card card">
            <h3 class="aside-title">从模板开始</h3>
            <div class="tpl-grid">${DECK_TEMPLATES.map((t) => `
              <button class="tpl-card" data-act="template">
                <div class="tpl-cover ${t.tone}"></div>
                <div class="tpl-name">${esc(t.name)}</div><div class="tpl-tag">${esc(t.tag)}</div>
              </button>`).join('')}</div>
          </div>
        </div>
      </div>
    </div></div>`;
  }

  function videoHomeHtml() {
    const stats = [['12', '已交付成片'], ['1', '生成中'], ['¥36.40', '本月成本']];
    const cards = VIDEO_PROJECTS.map((v, i) => `
      <button class="video-card" data-video="${v.id}">
        <div class="video-cover ${'abcd'[i % 4]}">
          <div class="code-ghost">const value = useMemo(() =&gt;\n  compute(input), [input]);\n\nexport function useUser() {\n  const [state, setState] = useState();\n}</div>
          <div class="cover-title">${esc(v.title)}</div>
        </div>
        <div class="video-body">
          <div class="video-title">${esc(v.title)}</div>
          <div class="video-meta">${esc(v.meta)}</div>
          <div class="video-foot">
            <span class="badge ${v.status === '已完成' ? 'badge-green' : v.status === '生成中' ? 'badge-blue' : 'badge-muted'}">${esc(v.status)}</span>
            <span class="tag">${v.length} · ${v.ratio}</span>
            ${v.progress ? `<span class="foot-note" style="margin-left:auto">${v.progress}%</span>` : `<span class="foot-note" style="margin-left:auto">${esc(v.updated)}</span>`}
          </div>
        </div>
      </button>`).join('');
    return `<div class="page-scroll"><div class="page">
      <section class="hero">
        <div>
          <div class="eyebrow">Code2Video · 视频</div>
          <h1>用代码生成讲解视频</h1>
          <p>选一段代码，自动完成需求访谈、方案、分镜、素材与合成；每一阶段都可确认、可回退、可只重做一镜。</p>
          <div class="btn-row" style="margin-top:16px">
            <button class="btn btn-primary" data-act="new-video">＋ 新建视频</button>
            <button class="btn btn-secondary" data-act="import-code">导入代码仓库</button>
          </div>
        </div>
        <div class="hero-stats">${stats.map((s) => `<div class="hero-stat"><strong>${s[0]}</strong><span>${s[1]}</span></div>`).join('')}</div>
      </section>
      <div class="section-head"><h2>最近视频</h2><span class="tag">按更新时间排序</span></div>
      <div class="video-grid">${cards}
        <button class="new-card" data-act="new-video"><span class="new-plus">＋</span><strong>新建视频</strong><span>从代码或仓库开始</span></button>
      </div>
    </div></div>`;
  }

  /* ---------- 工作台 ---------- */

  function stepsHtml() {
    return VIDEO_STEPS.map((s) => {
      const state = s.id === S.step ? 'active' : (s.id < S.step ? 'done' : (s.id > S.maxStep ? 'locked' : ''));
      const label = s.id === S.step ? '进行中' : (s.id < S.step ? '已确认' : (s.id > S.maxStep ? '待制作' : '待确认'));
      return `<button class="step ${state}" data-step="${s.id}">
        <span class="step-num">${s.id < S.step ? '✓' : s.id}</span>
        <span class="step-label">${esc(s.label)}</span>
        <span class="step-state">${label}</span>
      </button>`;
    }).join('');
  }

  function budgetPct() { return Math.min(100, Math.round(S.budget / 2 * 100)); }

  function studioHtml() {
    return `<div class="studio">
      <aside class="studio-rail">
        <div class="project-pill">
          <div class="pill-top"><span>当前视频</span><span class="badge badge-muted">60s</span></div>
          <div class="pill-name">useEffect 依赖数组</div>
          <div class="pill-meta">TypeScript · 16:9 · v0.3</div>
        </div>
        <nav class="steps">${stepsHtml()}</nav>
        <div class="rail-bottom">
          <div class="budget-card">
            <div class="budget-row"><span>预算</span><strong data-budget-text>${fmtMoney(S.budget)} / ¥2.00</strong></div>
            <div class="budget-track"><span data-budget-fill style="width:${budgetPct()}%"></span></div>
            <div class="budget-note">所有付费调用前都会先确认</div>
          </div>
          <div class="code-card">
            <div class="code-row"><span>代码源</span><span class="badge badge-blue">已绑定</span></div>
            <div class="code-row"><code>src/hooks/useUser.ts</code></div>
            <div class="code-row"><span>commit a3f9c21</span><span>main</span></div>
          </div>
        </div>
      </aside>
      <section class="studio-main">
        <header class="studio-topbar">
          <div class="crumb"><span>多媒体</span><span class="crumb-sep">/</span><span>视频</span><span class="crumb-sep">/</span><strong>useEffect 依赖数组</strong><span class="badge badge-muted">${esc(VIDEO_STEPS[S.step - 1].label)}</span></div>
          <div class="topbar-actions">
            <div class="mode-switch">
              <button class="${S.mode === 'guided' ? 'active' : ''}" data-mode="guided">引导模式</button>
              <button class="${S.mode === 'autopilot' ? 'active' : ''}" data-mode="autopilot">自动驾驶</button>
            </div>
            <div class="save-state"><span class="live-dot"></span>已自动保存</div>
          </div>
        </header>
        <div class="stage" id="stage">${stageHtml()}</div>
      </section>
      <aside class="assistant">
        <div class="assistant-head">
          <div><div class="assistant-title">导演助手</div><div class="assistant-sub"><span class="live-dot"></span>在线 · 会解释每一步</div></div>
          <button class="icon-btn" data-assistant-clear title="清空对话">×</button>
        </div>
        <div class="assistant-body" id="assistantBody"></div>
        <div class="quick-row" id="quickRow"></div>
        <form class="assistant-input" id="assistantForm">
          <input id="assistantInput" placeholder="问点什么，比如：为什么先做小样？" autocomplete="off" />
          <button type="submit" class="send-btn" aria-label="发送">↑</button>
        </form>
      </aside>
    </div>`;
  }

  function stageHtml() {
    if (S.step === 1) return step1Html();
    if (S.step === 2) return step2Html();
    if (S.step === 3) return step3Html();
    if (S.step === 4) return step4Html();
    if (S.step === 5) return step5Html();
    if (S.step === 6) return step6Html();
    return step7Html();
  }

  /* ---------- 步骤 1 ---------- */

  function step1Html() {
    const q = INTAKE_QUESTIONS[S.qIndex];
    const logs = INTAKE_QUESTIONS.map((item, i) => {
      const val = S.answers[item.key];
      const cls = i === S.qIndex ? 'current' : (i < S.qIndex ? 'done' : '');
      return `<div class="log-item ${cls}"><span class="log-dot"></span><span>${esc(item.kicker)}${val ? `<span class="log-answer">${esc(val)}</span>` : ''}</span></div>`;
    }).join('');
    const options = q.options.map((o) => `<button class="chip ${S.answers[q.key] === o ? 'selected' : ''}" data-q-option="${esc(o)}">${esc(o)}</button>`).join('');
    const free = q.free ? `<input class="input" id="qFree" style="margin-top:10px" placeholder="也可以自己写一句" value="${esc(S.answers[q.key] && !q.options.includes(S.answers[q.key]) ? S.answers[q.key] : '')}" />` : '';
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 01 · 需求访谈</div>
        <h1>先确认这段代码要讲给谁</h1>
        <p>5 个问题决定脚本结构、视觉密度和预算；答完才会生成方案。</p>
      </div>
      <div class="code-source">
        <div class="code-icon">&lt;/&gt;</div>
        <div class="code-meta"><div class="code-path">src/hooks/useUser.ts</div><div class="code-sub">react-app · main · commit a3f9c21 · 42 行 · TypeScript</div></div>
        <button class="btn btn-sm btn-secondary" data-act="change-code">更换</button>
      </div>
      <div class="intake-grid">
        <div class="intake-log">${logs}</div>
        <div class="question-card">
          <div class="question-kicker"><span>${esc(q.kicker)}</span><span class="question-index">${String(S.qIndex + 1).padStart(2, '0')} / 05</span></div>
          <h2 class="question-title">${esc(q.title)}</h2>
          <p class="question-hint">${esc(q.hint)}</p>
          <div class="chip-row">${options}</div>
          ${free}
          <div class="intake-foot">
            <button class="btn btn-primary" data-intake-next>${S.qIndex === INTAKE_QUESTIONS.length - 1 ? '生成方案' : '下一题'}</button>
            <span class="foot-note">已确认 ${Object.keys(S.answers).length} / 5</span>
          </div>
        </div>
      </div>
    </div>`;
  }

  /* ---------- 步骤 2 ---------- */

  function step2Html() {
    const cards = CONCEPTS.map((c) => `
      <button class="concept-card ${S.concept === c.id ? 'selected' : ''}" data-concept="${c.id}">
        <span class="concept-letter">${c.id}</span>
        <h3 class="concept-title">${esc(c.title)}</h3>
        <p class="concept-hook">${esc(c.hook)}</p>
        <p class="concept-why">为什么有效：${esc(c.why)}</p>
        <div class="concept-tags">${c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
        <div class="concept-cost">预估 <strong>${fmtMoney(c.cost)}</strong> · ${esc(c.runtime)}</div>
      </button>`).join('');
    const picked = CONCEPTS.find((c) => c.id === S.concept) || CONCEPTS[0];
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 02 · 方案提案</div>
        <h1>三个方向，选一个再往下走</h1>
        <p>重点看「为什么有效」，它决定这支视频能不能被记住。</p>
      </div>
      <div class="concept-grid">${cards}</div>
      <div class="apply-bar">
        <span class="foot-note">已选方案 ${picked.id} · 预计 ${fmtMoney(picked.cost)}</span>
        <span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" data-act="mix">混搭方案</button>
        <button class="btn btn-primary" data-concept-apply>采用方案 ${picked.id}，进入小样</button>
      </div>
    </div>`;
  }

  /* ---------- 步骤 3 ---------- */

  function step3Html() {
    const pct = S.sampleProgress;
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 03 · 小样确认</div>
        <h1>先看 15 秒，再决定整片</h1>
        <p>小样只生成开场钩子和一个代表镜头，成本约为整片的 1/5。</p>
      </div>
      <div class="sample-grid">
        <div class="sample-player">
          <div class="player-screen">
            <div class="code">const timer = <b>useRef</b>(null);<br /><br />useEffect(() =&gt; {<br />&nbsp;&nbsp;timer.current = setInterval(() =&gt; {<br />&nbsp;&nbsp;&nbsp;&nbsp;setCount(<em>count + 1</em>);<br />&nbsp;&nbsp;}, 1000);<br />}, []); <em>// 这里拿到的是旧值</em></div>
            <div class="player-title">这段代码，拿到的是旧值</div>
            <div class="player-sub">缓存是什么 · 15 秒小样 · 方案 A</div>
            <button class="play-btn" data-sample-play>${S.samplePlaying ? '❚❚' : '▶'}</button>
          </div>
          <div class="player-bar">
            <div class="player-track"><span data-sample-bar style="width:${pct}%"></span></div>
            <div class="player-meta"><span>小样预览</span><span data-sample-time>00:${String(Math.round(pct * 0.15)).padStart(2, '0')} / 00:15</span></div>
          </div>
        </div>
        <div class="sample-side">
          <div class="side-card">
            <h3 class="side-title">小样包含</h3>
            <div class="check-list"><span>开场钩子（6s）</span><span>代表镜头（9s）</span><span>真实音色 · 晓晓</span><span>音乐垫底</span></div>
          </div>
          <div class="side-card">
            <h3 class="side-title">哪里需要改？</h3>
            <div class="feedback-row">${['开场太快', '旁白太慢', '字幕太小', '风格不对'].map((f) => `<button class="mini-chip ${S.feedback[f] ? 'selected' : ''}" data-fb="${f}">${f}</button>`).join('')}</div>
            <div class="cost-note">现在修改最便宜；整片生成后再改，成本会高 3–5 倍。</div>
          </div>
          <div class="btn-row">
            <button class="btn btn-secondary" data-sample-redo>重做小样</button>
            <span class="spacer"></span>
            <button class="btn btn-primary" data-sample-ok>确认小样</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  /* ---------- 步骤 4 ---------- */

  function selectedScene() {
    const id = S.sceneId || 3;
    return SCENES.find((s) => s.id === id) || SCENES[2];
  }

  function step4Html() {
    const sel = selectedScene();
    const rows = SCENES.map((s) => `
      <button class="scene-row ${sel.id === s.id ? 'selected' : ''}" data-scene="${s.id}">
        <span class="scene-idx">${s.id}</span>
        <span class="scene-body"><span class="scene-title">${esc(s.title)}</span><span class="scene-narr">${esc(s.narration)}</span></span>
        <span class="scene-meta"><span class="tag">${s.duration}s</span><span class="tag">${esc(s.type)}</span></span>
      </button>`).join('');
    const total = SCENES.reduce((n, s) => n + s.duration, 0);
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 04 · 分镜脚本</div>
        <h1>六镜，58 秒，每一镜都能单独改</h1>
        <p>分镜是整条视频的合同；点任意一镜，只重做这一镜。</p>
      </div>
      <div class="scene-list">${rows}</div>
      <div class="scene-detail">
        <div class="btn-row">
          <strong style="font-size:12px">第 ${sel.id} 镜 · ${esc(sel.title)}</strong>
          <span class="spacer"></span>
          <span class="foot-note">时长</span>
          <span class="stepper"><button data-dur="-1">−</button><strong>${sel.duration}s</strong><button data-dur="1">＋</button></span>
        </div>
        <p style="margin:8px 0 0;font-size:11.5px;color:var(--muted)">旁白：${esc(sel.narration)}</p>
        <div class="btn-row" style="margin-top:10px">
          <span class="tag">${esc(sel.visual)}</span>
          <span class="spacer"></span>
          <button class="btn btn-sm btn-secondary" data-scene-regen>只重生成这一镜</button>
        </div>
      </div>
      <div class="story-total">
        <span>总时长 ${total}s</span><span>6 镜</span><span>方案 A</span>
        <span class="spacer"></span>
        <button class="btn btn-primary btn-sm" data-next="5">下一步：生成素材</button>
      </div>
    </div>`;
  }

  /* ---------- 步骤 5 ---------- */

  function step5Html() {
    const done = S.assets.filter((a) => a.status === 'done').length;
    const rows = S.assets.map((a) => `
      <div class="asset-row">
        <span class="asset-name">${esc(a.name)}</span><span class="tag">${esc(a.type)}</span>
        <span class="asset-type">${fmtMoney(a.cost)}</span>
        <span class="asset-status ${a.status}" data-asset-status="${a.id}">${a.status === 'done' ? '已完成' : a.status === 'running' ? '生成中…' : '待生成'}</span>
      </div>`).join('');
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 05 · 素材生成</div>
        <h1>按项生成，随时可以停</h1>
        <p>每项都有独立成本；已完成的素材不会重复计费。</p>
      </div>
      <div class="asset-head">
        <strong style="font-size:11.5px">${done} / ${S.assets.length} 已完成</strong>
        <div class="progress gen-progress" style="flex:1;margin:0"><span style="width:${Math.round(done / S.assets.length * 100)}%"></span></div>
        <span class="foot-note">已花费 ${fmtMoney(S.budget)}</span>
      </div>
      <div class="asset-list">${rows}</div>
      <div class="btn-row" style="margin-top:14px">
        <span class="foot-note">预计总成本 ${fmtMoney(S.assets.reduce((n, a) => n + a.cost, 0))}</span>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-start-assets ${S.assetRunning || done === S.assets.length ? 'disabled' : ''}>${done === S.assets.length ? '素材已就绪' : '开始生成'}</button>
        <button class="btn btn-secondary" data-next="6" ${done === S.assets.length ? '' : 'disabled'}>下一步：合成质检</button>
      </div>
    </div>`;
  }

  /* ---------- 步骤 6 ---------- */

  function step6Html() {
    const warns = QA_ITEMS.filter((q) => q.status === 'warn').length;
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 06 · 合成质检</div>
        <h1>8 道质量门，2 个警告</h1>
        <p>警告不会阻止合成，但会在成片里留下能感知的问题。</p>
      </div>
      <div class="qa-summary"><strong>6 通过</strong><span class="badge badge-amber">${warns} 警告</span><span class="foot-note">建议先处理第 3 镜旁白时长</span></div>
      <div class="qa-list">${QA_ITEMS.map((q) => `
        <div class="qa-row">
          <span class="qa-id">${q.id}</span><span class="qa-label">${esc(q.label)}</span>
          ${q.note ? `<span class="qa-note">${esc(q.note)}</span>` : ''}
          <span class="qa-status ${q.status}">${q.status === 'pass' ? '通过' : '警告'}</span>
        </div>`).join('')}</div>
      <div class="btn-row" style="margin-top:14px">
        <button class="btn btn-secondary" data-qa-back>打回第 4 步修改</button>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-next="7">确认并进入成片</button>
      </div>
    </div>`;
  }

  /* ---------- 步骤 7 ---------- */

  function step7Html() {
    return `<div class="stage-inner">
      <div class="stage-head">
        <div class="eyebrow">Step 07 · 成片交付</div>
        <h1>成片已就绪</h1>
        <p>时长 58 秒 · 1080p · 16:9；可一键导出竖版与字幕。</p>
      </div>
      <div class="deliver-grid">
        <div class="deliver-preview">
          <div class="player-screen">
            <div class="code">export function useUser(id) {<br />&nbsp;&nbsp;const [user, setUser] = useState(null);<br /><br />&nbsp;&nbsp;useEffect(() =&gt; {<br />&nbsp;&nbsp;&nbsp;&nbsp;fetchUser(id).then(setUser);<br />&nbsp;&nbsp;}, []); <em>// 缺少 id</em><br />}</div>
            <div class="player-title">一次渲染，一次快照</div>
            <div class="player-sub">useEffect 依赖数组 · 58s · 1080p</div>
            <button class="play-btn" data-act="play-final">▶</button>
          </div>
          <div class="player-bar">
            <div class="player-track"><span style="width:100%"></span></div>
            <div class="player-meta"><span>成片预览</span><span>00:58 / 00:58</span></div>
          </div>
        </div>
        <div class="deliver-info">
          <div class="side-card">
            <h3 class="side-title">成片信息</h3>
            <div class="info-list">
              <div class="info-row"><span>画幅</span><strong>16:9 · 1080p</strong></div>
              <div class="info-row"><span>时长</span><strong>58s</strong></div>
              <div class="info-row"><span>旁白</span><strong>晓晓 · 中文</strong></div>
              <div class="info-row"><span>字幕</span><strong>已生成</strong></div>
            </div>
          </div>
          <div class="side-card">
            <h3 class="side-title">成本明细</h3>
            <div class="cost-row"><span>素材生成</span><span>¥0.41</span></div>
            <div class="cost-row"><span>配音 / 配乐</span><span>¥0.22</span></div>
            <div class="cost-row"><span>合成</span><span>¥0.09</span></div>
            <div class="cost-row total"><span>合计</span><span>¥0.72</span></div>
          </div>
          <div class="side-card">
            <h3 class="side-title">决策记录</h3>
            <div class="decision-list">${DECISIONS.map((d) => `<div class="decision-row"><span>${d.time}</span>${esc(d.text)}</div>`).join('')}</div>
          </div>
          <div class="btn-row">
            <button class="btn btn-primary" data-act="export-mp4">导出 MP4</button>
            <button class="btn btn-secondary" data-act="export-vertical">竖版 9:16</button>
            <button class="btn btn-ghost btn-sm" data-act="export-srt">仅字幕</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  /* ---------- 助手 ---------- */

  function assistantMessagesHtml() {
    const msgs = S.messages.length ? S.messages : [{ role: 'bot', text: ASSISTANT_OPENERS[S.step] }];
    return msgs.map((m) => `<div class="msg ${m.role}">${esc(m.text)}</div>`).join('');
  }

  function renderAssistant() {
    const body = $('#assistantBody');
    if (body) {
      body.innerHTML = assistantMessagesHtml();
      body.scrollTop = body.scrollHeight;
    }
    const quick = $('#quickRow');
    if (quick) quick.innerHTML = (QUICK_REPLIES[S.step] || []).map((q) => `<button class="quick-chip" data-quick="${esc(q)}">${esc(q)}</button>`).join('');
    bindAssistant();
  }

  function answerFor(text) {
    const hit = CANNED.find((c) => c.keys.every((k) => text.includes(k)));
    return hit ? hit.text : '这个阶段建议先按左侧步骤推进；有具体不确定的点，我可以按当前代码和预算给出判断。';
  }

  function sendMessage(text) {
    const t = String(text || '').trim();
    if (!t) return;
    S.messages.push({ role: 'user', text: t });
    S.messages.push({ role: 'bot', text: answerFor(t) });
    renderAssistant();
  }

  function bindAssistant() {
    const form = $('#assistantForm');
    if (form) form.onsubmit = (e) => {
      e.preventDefault();
      const input = $('#assistantInput');
      sendMessage(input.value);
      input.value = '';
    };
    $$('[data-quick]').forEach((b) => { b.onclick = () => sendMessage(b.dataset.quick); });
    const clear = $('[data-assistant-clear]');
    if (clear) clear.onclick = () => { S.messages = []; renderAssistant(); };
  }

  /* ---------- 渲染与绑定 ---------- */

  function render() {
    $('#moduleActions').innerHTML = moduleActionsHtml();
    const host = $('#mainView');
    if (S.media === 'deck') {
      host.innerHTML = deckHtml();
      bindShell();
      return;
    }
    if (S.screen === 'list') {
      host.innerHTML = videoHomeHtml();
      bindShell();
      return;
    }
    host.innerHTML = studioHtml();
    bindShell();
    bindStudio();
  }

  function renderStage() {
    const stage = $('#stage');
    if (!stage) return;
    stage.innerHTML = stageHtml();
    bindStage();
  }

  function bindShell() {
    $$('[data-media]').forEach((b) => { b.onclick = () => switchMedia(b.dataset.media); });
    $$('[data-act]').forEach((b) => { b.onclick = () => handleAction(b.dataset.act); });
    $$('[data-video]').forEach((b) => { b.onclick = () => enterStudio(b.dataset.video); });
  }

  function bindStudio() {
    $$('[data-step]').forEach((b) => { b.onclick = () => goStep(Number(b.dataset.step)); });
    $$('[data-mode]').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.mode === 'autopilot') { toast('UI 稿暂演示引导模式；自动驾驶会一键跑完左侧 7 步'); return; }
        S.mode = b.dataset.mode;
        render();
      };
    });
    bindStage();
    bindAssistant();
  }

  function bindStage() {
    const stage = $('#stage');
    if (!stage) return;
    $$('[data-q-option]', stage).forEach((b) => {
      b.onclick = () => {
        const q = INTAKE_QUESTIONS[S.qIndex];
        S.answers[q.key] = b.dataset.qOption;
        renderStage();
      };
    });
    const next = $('[data-intake-next]', stage);
    if (next) next.onclick = () => {
      const q = INTAKE_QUESTIONS[S.qIndex];
      const free = $('#qFree', stage);
      if (free && free.value.trim()) S.answers[q.key] = free.value.trim();
      if (!S.answers[q.key]) { toast('先选一个方向，或者自己写一句'); return; }
      if (S.qIndex < INTAKE_QUESTIONS.length - 1) {
        S.qIndex += 1;
        renderStage();
      } else {
        S.maxStep = Math.max(S.maxStep, 2);
        goStep(2);
        toast('方案已生成：3 个方向待确认');
      }
    };
    $$('[data-concept]', stage).forEach((b) => {
      b.onclick = () => { S.concept = b.dataset.concept; renderStage(); };
    });
    const apply = $('[data-concept-apply]', stage);
    if (apply) apply.onclick = () => {
      S.maxStep = Math.max(S.maxStep, 3);
      goStep(3);
      toast('已采用方案 ' + S.concept + '，开始生成 15 秒小样');
    };
    const play = $('[data-sample-play]', stage);
    if (play) play.onclick = () => toggleSample();
    $$('[data-fb]', stage).forEach((b) => {
      b.onclick = () => { S.feedback[b.dataset.fb] = !S.feedback[b.dataset.fb]; b.classList.toggle('selected'); };
    });
    const redo = $('[data-sample-redo]', stage);
    if (redo) redo.onclick = () => { S.sampleProgress = 0; updateSampleUI(); toast('已重新生成小样'); };
    const ok = $('[data-sample-ok]', stage);
    if (ok) ok.onclick = () => {
      if (S.sampleTimer) { clearInterval(S.sampleTimer); S.sampleTimer = null; }
      S.maxStep = Math.max(S.maxStep, 4);
      goStep(4);
      toast('小样已确认，进入分镜脚本');
    };
    $$('[data-scene]', stage).forEach((b) => {
      b.onclick = () => { S.sceneId = Number(b.dataset.scene); renderStage(); };
    });
    $$('[data-dur]', stage).forEach((b) => {
      b.onclick = () => {
        const patch = Number(b.dataset.dur);
        const sel = selectedScene();
        sel.duration = Math.max(3, sel.duration + patch);
        renderStage();
      };
    });
    const regen = $('[data-scene-regen]', stage);
    if (regen) regen.onclick = () => toast('只重生成第 ' + selectedScene().id + ' 镜，预计 ¥0.03');
    const nextBtn = $('[data-next]', stage);
    if (nextBtn) nextBtn.onclick = () => {
      const target = Number(nextBtn.dataset.next);
      S.maxStep = Math.max(S.maxStep, target);
      if (target === 5) S.assetDone = S.assets.every((a) => a.status === 'done');
      goStep(target);
    };
    const start = $('[data-start-assets]', stage);
    if (start) start.onclick = runAssets;
    const qaBack = $('[data-qa-back]', stage);
    if (qaBack) qaBack.onclick = () => goStep(4);
  }

  async function runAssets() {
    if (S.assetRunning) return;
    S.assetRunning = true;
    const start = $('[data-start-assets]');
    if (start) { start.disabled = true; start.textContent = '生成中…'; }
    for (const asset of S.assets) {
      if (asset.status === 'done') continue;
      asset.status = 'running';
      updateAssetUI();
      await sleep(520);
      asset.status = 'done';
      S.budget += asset.cost;
      updateAssetUI();
    }
    S.assetRunning = false;
    S.assetDone = true;
    renderStage();
    updateBudgetUI();
    toast('素材已全部生成，可以进入合成质检');
  }

  function updateAssetUI() {
    S.assets.forEach((a) => {
      const el = $(`[data-asset-status="${a.id}"]`);
      if (!el) return;
      el.className = 'asset-status ' + a.status;
      el.textContent = a.status === 'done' ? '已完成' : a.status === 'running' ? '生成中…' : '待生成';
    });
    const done = S.assets.filter((a) => a.status === 'done').length;
    const bar = $('.asset-head .progress span');
    if (bar) bar.style.width = Math.round(done / S.assets.length * 100) + '%';
    updateBudgetUI();
  }

  function updateBudgetUI() {
    const txt = $('[data-budget-text]');
    if (txt) txt.textContent = fmtMoney(S.budget) + ' / ¥2.00';
    const fill = $('[data-budget-fill]');
    if (fill) fill.style.width = budgetPct() + '%';
  }

  function toggleSample() {
    if (S.samplePlaying) {
      S.samplePlaying = false;
      if (S.sampleTimer) { clearInterval(S.sampleTimer); S.sampleTimer = null; }
      updateSampleUI();
      return;
    }
    S.samplePlaying = true;
    if (S.sampleProgress >= 100) S.sampleProgress = 0;
    updateSampleUI();
    S.sampleTimer = setInterval(() => {
      S.sampleProgress = Math.min(100, S.sampleProgress + 2);
      updateSampleUI();
      if (S.sampleProgress >= 100) {
        clearInterval(S.sampleTimer);
        S.sampleTimer = null;
        S.samplePlaying = false;
        updateSampleUI();
      }
    }, 120);
  }

  function updateSampleUI() {
    const bar = $('[data-sample-bar]');
    if (bar) bar.style.width = S.sampleProgress + '%';
    const time = $('[data-sample-time]');
    if (time) time.textContent = '00:' + String(Math.round(S.sampleProgress * 0.15)).padStart(2, '0') + ' / 00:15';
    const play = $('[data-sample-play]');
    if (play) play.textContent = S.samplePlaying ? '❚❚' : '▶';
  }

  function switchMedia(media) {
    if (S.media === media) return;
    S.media = media;
    $$('[data-media]').forEach((b) => b.classList.toggle('active', b.dataset.media === media));
    render();
    const sc = $('.page-scroll');
    if (sc) sc.scrollTop = 0;
  }

  function handleAction(act) {
    if (act === 'new-deck' || act === 'all-decks' || act === 'templates' || act === 'template') { toast('UI 稿演示：Deck 生成入口保留原有流程'); return; }
    if (act === 'new-video') { resetStudio(); S.screen = 'studio'; render(); return; }
    if (act === 'import-code') { toast('UI 稿演示：可从 Git 仓库或本地目录导入代码'); return; }
    if (act === 'save-exit') { S.screen = 'list'; render(); toast('已保存视频草稿'); return; }
    if (act === 'export' || act === 'export-mp4') { toast('已开始导出 MP4 · 1080p'); return; }
    if (act === 'export-vertical') { toast('已开始导出 9:16 竖版'); return; }
    if (act === 'export-srt') { toast('字幕已导出'); return; }
    if (act === 'change-code') { toast('UI 稿演示：可重新选择代码文件与 commit'); return; }
    if (act === 'mix') { toast('UI 稿演示：可以把三个方案的开场 / 结构 / 收束自由组合'); return; }
    if (act === 'play-final') { toast('UI 稿演示：成片预览'); return; }
  }

  document.addEventListener('DOMContentLoaded', () => {
    render();
    bindAssistant();
  });
})();
