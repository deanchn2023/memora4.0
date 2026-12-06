// ============================================================
// NoteCompose — 全屏多媒体笔记编辑器（参考音频知识视图）
//   · 新建 / 编辑笔记，标题 + 富文本（多媒体）+ 附件
//   · Ctrl/Cmd+V 粘贴任意文件：保留名称 / 图标，双击打开
//   · iPhone 式文件夹分组：卡片中部互拖 → 生成文件夹卡片
// 纯 <script> 加载，挂 window.NoteCompose，注册到 ModuleRegistry
// ============================================================
(function () {
  'use strict';

  const PasteLinks = window.NotePasteLinks;

  const IMAGE_EXT = /^(png|jpe?g|gif|webp|svg|bmp|heic|heif)$/i;
  const AUDIO_EXT = /^(mp3|wav|m4a|aac|flac|ogg|opus|webm|aiff|wma)$/i;
  const VIDEO_EXT = /^(mp4|mov|avi|mkv|webm|m4v|wmv|flv|3gp)$/i;

  function mediaKindOf(name) {
    const ext = String(name || '').split('.').pop() || '';
    if (VIDEO_EXT.test(ext)) return 'video';
    if (AUDIO_EXT.test(ext)) return 'audio';
    return '';
  }

  // 扩展名 → 播放 MIME（覆盖历史附件的 octet-stream，确保 <video>/<audio> 可解码）
  const PLAYER_MIME = {
    mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime',
    webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
    wmv: 'video/x-ms-wmv', flv: 'video/x-flv', '3gp': 'video/3gpp',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
    aiff: 'audio/aiff', aif: 'audio/aiff', wma: 'audio/x-ms-wma'
  };
  function mimeForName(name) {
    const ext = (String(name || '').split('.').pop() || '').toLowerCase();
    return PLAYER_MIME[ext] || '';
  }

  /* 识别「视频会议 / 会议录屏 / 录音」类 URL（用于会议录屏分类展示） */
  function urlMeetingKind(url) {
    const u = String(url || '');
    if (/(feishu|larksuite|lark)\.[a-z.]+\/(minutes|vc)\//i.test(u)) return 'meeting';
    if (/\/(minutes|recordings?)\//i.test(u)) return 'meeting';
    if (/[?&](record|recording|from)=/i.test(u)) return 'meeting';
    if (/zoom\.us\/(rec|share)\//i.test(u)) return 'meeting';
    if (/teams\.(microsoft|live)\.com\//i.test(u) && /meeting|recording/i.test(u)) return 'meeting';
    if (/(wemeet|voovmeeting|meeting\.tencent)\./i.test(u)) return 'meeting';
    return '';
  }

  // 扩展名 / 名称 → 图标
  const ICON_RULES = [
    [/pdf$/i, '📕'],
    [/(doc|docx|pages|rtf)$/i, '📘'],
    [/(xls|xlsx|numbers|csv)$/i, '📗'],
    [/(ppt|pptx|key)$/i, '📙'],
    [/(zip|rar|7z|tar|gz|bz2)$/i, '🗜️'],
    [/(txt|md|log)$/i, '📄'],
    [/(mp3|wav|m4a|aac|flac|ogg)$/i, '🎵'],
    [/(mp4|mov|avi|mkv|webm|m4v)$/i, '🎬'],
    [IMAGE_EXT, '🖼️']
  ];

  function iconFor(name) {
    const ext = String(name || '').split('.').pop() || '';
    for (const [re, icon] of ICON_RULES) {
      if (re.test(ext) || re.test(String(name || ''))) return icon;
    }
    return '📎';
  }

  function isImageName(name) {
    const ext = String(name || '').split('.').pop() || '';
    return IMAGE_EXT.test(ext);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const NoteCompose = {
    _editingId: null,
    _attachments: [],     // 元数据 {id,name,ext,size}
    _noteMap: new Map(),  // id → note（含文件夹内成员）
    _editor: null,
    _bound: false,
    _objectUrls: [],      // 运行时媒体 Blob URL（离开页面统一 revoke）
    _rec: null,           // 录音状态 {active,startAt,timer,final,partial,asrBound}
    _fileRefs: [],        // 零拷贝本地原文件引用 [{path,name,size,hash}]
    _urlRefs: [],         // 粘贴的 URL 引用 [{url,name}]
    _blurTimer: null,     // 富文本失焦 → 自动识别/自动保存 防抖
    _refsExpanded: false, // 引用区折叠开关（收起时仅显示前若干项）
    _activeMediaKey: null,// 当前唯一展示播放器的多媒体项 key
    _refsCollapseLimit: 3,// 折叠态展示的引用条目数
    _vault: false,         // 当前编辑的是保险箱内笔记
    _vaultId: null,        // 保险箱条目 id
    _autoSaveT: null,      // 自动保存防抖
    _autoEnrichT: null,    // LLM 自动识别（含标签）防抖
    _mounting: false,      // 初始挂载期不触发自动保存

    init() {
      this._bind();
      this._injectRecorderUI();
    },

    $(id) { return document.getElementById(id); },

    setNoteMap(notes) {
      this._noteMap = new Map((notes || []).map(n => [n.id, n]));
    },

    _noteById(id) { return this._noteMap.get(id) || null; },

    // ------------------------------------------------------------
    // 事件绑定
    // ------------------------------------------------------------
    _bind() {
      if (this._bound) return;
      this._bound = true;
      this.$('neBack').addEventListener('click', () => this._cancel());
      // 标题 / 标签直接输入也要自动保存（此前只有正文会落脏）
      ['neTitle', 'neTagInput'].forEach(id => {
        this.$(id)?.addEventListener('input', () => this._scheduleAutoSave());
      });

      // 记事本右上角「新建笔记」
      this.$('notebookNewNoteBtn')?.addEventListener('click', () => this.openCreate());

      // 全域粘贴：编辑器任意位置（含正文外）可粘贴文件 / 多媒体 / URL
      this.$('noteEditorView').addEventListener('paste', (e) => this._onGlobalPaste(e), true);

      // Symlink Dropzone：点击选择 / 拖拽文件（零拷贝）
      const dz = this.$('neDropzone');
      dz.addEventListener('click', () => this._pickLocalFiles());
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('drag');
        this._dropLocalFiles(e.dataTransfer);
      });

      // Export
      this.$('neExportBtn').addEventListener('click', () => this._exportNote());
      // DrawNote：调用 dsh drawnote skill 生成精美图片
      this.$('neDrawNoteBtn').addEventListener('click', () => this._drawNote());
      // Esc 返回（不保存）
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !this.$('noteEditorView').classList.contains('hidden')) {
          if (document.activeElement && document.activeElement.id !== 'neTitle') {
            // 让富文本内部先处理（如关闭斜杠菜单），这里仅在非编辑器焦点时返回
          }
        }
      });
    },

    // ------------------------------------------------------------
    // 打开：新建
    // ------------------------------------------------------------
    openCreate(category) {
      this._resetRecorderUI();
      window.NoteMediaGuard?.pauseAll?.();
      this._revokeObjectUrls();
      clearTimeout(this._blurTimer);
      this._editingId = null;
      this._vault = false;
      this._vaultId = null;
      this._attachments = [];
      this._fileRefs = [];
      this._urlRefs = [];
      this._refsExpanded = false;
      this._activeMediaKey = null;
      this.$('neTitle').value = '';
      this.$('neTagInput').value = '';
      this.$('neAttachments').innerHTML = '';
      this.$('neFileRefs').innerHTML = '';
      this.$('neConfidential').checked = false;
      this._populateCategories(category || 'general');
      this._populateLiveMeta(null);
      this._mountEditor('');
      this.$('neTopbarLabel').textContent =
        window.i18n?.t('notebook.editor.new') || '新建笔记';
      this._show();
      this._renderRefs();
    },

    // ------------------------------------------------------------
    // 打开：编辑已有
    // ------------------------------------------------------------
    async openEditor(noteId) {
      if (!window.electronAPI) return;
      this._resetRecorderUI();
      window.NoteMediaGuard?.pauseAll?.();
      this._revokeObjectUrls();
      clearTimeout(this._blurTimer);
      const result = await window.electronAPI.notebookGetNote(noteId);
      const note = result?.note || result;
      if (!note) return;

      this._editingId = note.id;
      this._vault = false;
      this._vaultId = null;
      this._attachments = (note.attachments || []).slice();
      this._fileRefs = Array.isArray(note.fileRefs) ? note.fileRefs.slice() : [];
      this._urlRefs = Array.isArray(note.urlRefs) ? note.urlRefs.slice() : [];
      this._refsExpanded = false;
      this._activeMediaKey = null;
      this.$('neTitle').value = note.title || '';
      this.$('neTagInput').value = (note.tags || []).join(', ');
      this.$('neAttachments').innerHTML = '';
      this.$('neFileRefs').innerHTML = '';
      this.$('neConfidential').checked = !!note.confidential;
      this._populateCategories(note.category || 'general');
      this._populateLiveMeta(note);

      // 恢复正文：
      //  1) 富文本笔记：htmlContent，并为内联图片补回 dataURL
      //  2) 仅有纯文本 content 的笔记（如剪贴板自动侦测创建）：转成安全 HTML 回填，
      //     否则编辑器空白，失焦/返回时的自动保存会用空正文覆盖，造成内容永久丢失
      let html;
      if (note.htmlContent && note.htmlContent.trim()) {
        html = await this._hydrateHtml(note.htmlContent);
      } else if (note.content && note.content.trim() && !(note.imagePath && note.content.trim() === (note.title || '').trim())) {
        html = this._plainTextToHtml(note.content);
      } else {
        html = '';
      }
      // 图片笔记（剪贴板侦测等）：把 imagePath 图片作为只读块置顶展示，
      // 保存时会被 _normalizeHtml 剥离，不写入 htmlContent
      if (note.imagePath) {
        try {
          const r = await window.electronAPI.notebookGetImage(note.imagePath);
          if (r && r.success && r.dataUrl) {
            html = `<figure data-note-image contenteditable="false" style="margin:0 0 12px">` +
              `<img src="${r.dataUrl}" alt="${esc(note.title || '图片')}" style="max-width:100%;border-radius:12px;display:block"/>` +
              `</figure>` + html;
          }
        } catch (e) { /* ignore */ }
      }
      this._mountEditor(html);
      this._dirty = false;

      this.$('neTopbarLabel').textContent =
        window.i18n?.t('notebook.editor.edit') || '编辑笔记';
      this._show();
      // 统一渲染引用区（附件 / 本地文件 / URL，分类 + 折叠 + 单播放器）
      this._renderRefs();
    },

    // ------------------------------------------------------------
    // 打开：保险箱内笔记（与笔记本相同的富文本视图；文件为路径链接）
    // ------------------------------------------------------------
    async openVaultEntry(id) {
      if (!window.electronAPI || !id) return;
      this._resetRecorderUI();
      window.NoteMediaGuard?.pauseAll?.();
      this._revokeObjectUrls();
      clearTimeout(this._blurTimer);

      const detail = await window.electronAPI.vault.get(id);
      const e = detail?.data || detail?.entry || detail;
      if (!e || e.locked) return; // 未解锁不应到达此处
      const p = e.payload || {};

      this._vault = true;
      this._vaultId = id;
      this._editingId = null;
      this._attachments = [];
      this._fileRefs = Array.isArray(p.fileRefs) ? p.fileRefs.slice() : [];
      this._urlRefs = Array.isArray(p.urlRefs) ? p.urlRefs.slice() : [];
      this._refsExpanded = false;
      this._activeMediaKey = null;
      this.$('neTitle').value = e.title || '';
      this.$('neTagInput').value = (p.tags || []).join(', ');
      this.$('neAttachments').innerHTML = '';
      this.$('neFileRefs').innerHTML = '';
      this.$('neConfidential').checked = !!p.confidential;
      this._populateCategories(p.category || 'general');
      this._populateLiveMeta({ customer: p.customer, stage: p.stage });

      // 内联图片经路径链接读取字节 → Blob URL
      const html = await this._hydrateVaultHtml(p.htmlContent || '');
      this._mountEditor(html);

      this.$('neTopbarLabel').textContent =
        window.i18n?.t('vault.editor.label') || '保险箱笔记';
      this._show();
      this._renderRefs();
    },

    /** 保险箱笔记：img[data-ref] → 经本地路径读取字节回填 src（零拷贝） */
    async _hydrateVaultHtml(html) {
      const d = document.createElement('div');
      d.innerHTML = html || '';
      const byRef = new Map();
      this._fileRefs.forEach(r => { if (r.refId) byRef.set(r.refId, r); });
      const imgs = [...d.querySelectorAll('img[data-ref]')];
      for (const im of imgs) {
        const ref = byRef.get(im.getAttribute('data-ref'));
        if (!ref?.path) continue;
        try {
          const r = await window.electronAPI.doclib.mediaBytes(ref.path);
          const dd = r?.ok ? r.data : r;
          if (dd?.bytes) {
            const mt = mimeForName(ref.name) || dd.mime || 'image/png';
            const u = URL.createObjectURL(new Blob([dd.bytes], { type: mt }));
            this._objectUrls.push(u);
            im.setAttribute('src', u);
          }
        } catch (e) { /* 文件不可读：留空 */ }
      }
      return d.innerHTML;
    },

    _mountEditor(html) {
      this._mounting = true;
      const mount = this.$('neEditor');
      if (this._editor) { this._editor.destroy(); this._editor = null; }
      mount.innerHTML = '';
      this._editor = new window.RichEditor(mount, {
        minHeight: 360,
        maxHeight: 'none',
        compact: false,
        mode: 'richtext',
        placeholder: window.i18n?.t('notebook.editor.placeholder') || '开始记录…',
        onPasteFile: (file) => this._handlePastedFile(file),
        // RichEditor 的正文输入只触发 onAutoSave（不会触发 onChange）：
        // 必须在这里落脏并防抖保存，否则「输入后立即返回」会因 _dirty=false 丢内容
        onAutoSave: () => {
          if (this._mounting) return;
          this._scheduleAutoSave();
          this._scheduleAutoEnrich();
        },
        onChange: () => {
          if (this._mounting) return;
          this._scheduleAutoSave();
          this._scheduleAutoEnrich();
        },
        onBlur: () => this._onEditorBlur()
      });
      if (html) this._editor.setHTML(html);
      setTimeout(() => { this._mounting = false; this._dirty = false; }, 60);
    },

    _populateCategories(selected) {
      const sel = this.$('neCategory');
      sel.innerHTML = '';
      let cats = [];
      try { cats = window.App?.getAllCategories?.() || []; } catch (e) { cats = []; }
      if (!cats.length) cats = [{ key: 'general', label: '其他' }];
      cats.forEach(c => {
        const o = document.createElement('option');
        o.value = c.key;
        o.textContent = c.label;
        if (c.key === selected) o.selected = true;
        sel.appendChild(o);
      });
    },

    // ------------------------------------------------------------
    // 粘贴文件
    // ------------------------------------------------------------
    async _handlePastedFile(file) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const name = file.name || ('pasted-' + Date.now());
        const ext = (name.split('.').pop() || '').toLowerCase();
        const saved = await window.electronAPI.notebookExtras.saveAttachment({ name, ext, bytes });
        if (!saved.success) throw new Error(saved.error);
        const att = saved.attachment;
        this._attachments.push(att);
        this._scheduleAutoSave();

        if ((file.type || '').startsWith('image/') || isImageName(name)) {
          const r = await window.electronAPI.notebookExtras.attachmentDataUrl(att.id);
          const src = r.success ? r.dataUrl : '';
          this._insertHtmlAtCursor(
            `<img data-attachment-id="${att.id}" alt="${esc(att.name)}" src="${src}" style="max-width:100%;border-radius:12px;margin:6px 0"/>`
          );
        } else {
          this._renderRefs();
        }
      } catch (e) {
        console.error('[NoteCompose] paste file failed:', e);
        window.App?.showToast?.(
          window.i18n?.t('notebook.editor.pasteFailed') || '粘贴文件失败', 'error');
      }
    },

    _insertHtmlAtCursor(html) {
      this._editor.focus();
      document.execCommand('insertHTML', false, html);
    },

    /* ============================================================
       统一引用区：附件 / 本地文件 / URL
         · 分类（视频 / 音频 / 会议录屏 / 文件与链接）
         · 折叠（收起仅显示前 N 项，点「更多」展开）
         · 单播放器（仅当前激活的多媒体展示播放器，其余点播放）
       ============================================================ */

    _collectRefItems() {
      const items = [];
      for (const a of this._attachments) {
        if (isImageName(a.name)) continue;
        const media = mediaKindOf(a.name);
        items.push({
          key: 'att:' + a.id, kind: 'att', att: a, name: a.name, size: a.size,
          media,
          section: media === 'video' ? 'video' : media === 'audio' ? 'audio' : 'file'
        });
      }
      for (const r of this._fileRefs) {
        const media = r.isDir ? '' : mediaKindOf(r.name);
        items.push({
          key: 'ref:' + r.path, kind: 'ref', ref: r, name: r.name, size: r.size,
          isDir: !!r.isDir, path: r.path, media,
          section: media === 'video' ? 'video' : media === 'audio' ? 'audio' : 'file'
        });
      }
      for (const u of this._urlRefs) {
        const meet = urlMeetingKind(u.url);
        items.push({
          key: 'url:' + u.url, kind: 'url', url: u.url, name: u.name,
          media: meet, section: meet ? 'meeting' : 'file'
        });
      }
      return items;
    },

    _renderRefs() {
      const tray = this.$('neAttachments');
      if (!tray) return;
      // 重建前先暂停：被移出 DOM 的媒体元素不会自动停止播放
      window.NoteMediaGuard?.pauseAll?.();
      this._revokeObjectUrls();
      tray.innerHTML = '';
      tray.classList.remove('ne-refs-filled');

      const items = this._collectRefItems();
      if (!items.length) return;

      // 唯一可内联播放的多媒体
      if (!items.some(p => p.key === this._activeMediaKey &&
          (p.media === 'video' || p.media === 'audio'))) {
        const first = items.find(p => p.media === 'video' || p.media === 'audio');
        this._activeMediaKey = first ? first.key : null;
      }

      const groups = [
        { key: 'video', icon: '🎬', title: window.i18n?.t('notebook.refs.video') || '视频' },
        { key: 'audio', icon: '🎵', title: window.i18n?.t('notebook.refs.audio') || '音频 / 录音' },
        { key: 'meeting', icon: '🎞️', title: window.i18n?.t('notebook.refs.meeting') || '会议录屏' },
        { key: 'file', icon: '📎', title: window.i18n?.t('notebook.refs.files') || '文件与链接' }
      ];

      let budget = this._refsExpanded ? Infinity : this._refsCollapseLimit;
      let shown = 0;
      for (const g of groups) {
        const list = items.filter(it => it.section === g.key);
        if (!list.length) continue;
        let sectionEl = null, bodyEl = null;
        for (const it of list) {
          if (budget <= 0) break;
          if (!sectionEl) {
            sectionEl = document.createElement('div');
            sectionEl.className = 'ne-ref-group';
            const h = document.createElement('div');
            h.className = 'ne-ref-group-head';
            h.innerHTML =
              '<span class="ne-ref-group-icon">' + g.icon + '</span>' +
              '<span class="ne-ref-group-title">' + esc(g.title) + '</span>' +
              '<span class="ne-ref-group-count">' + list.length + '</span>';
            bodyEl = document.createElement('div');
            bodyEl.className = 'ne-ref-group-body';
            sectionEl.append(h, bodyEl);
          }
          bodyEl.appendChild(this._refRow(it));
          budget--;
          shown++;
        }
        if (sectionEl) tray.appendChild(sectionEl);
      }

      const hiddenCount = items.length - shown;
      if (hiddenCount > 0 || this._refsExpanded) {
        const foot = document.createElement('button');
        foot.type = 'button';
        foot.className = 'ne-ref-more';
        foot.textContent = this._refsExpanded
          ? (window.i18n?.t('notebook.refs.collapse') || '收起')
          : (window.i18n?.t('notebook.refs.more') || '更多') + ' (' + hiddenCount + ')';
        foot.addEventListener('click', () => {
          this._refsExpanded = !this._refsExpanded;
          this._renderRefs();
        });
        tray.appendChild(foot);
      }
      tray.classList.add('ne-refs-filled');

      if (this._activeMediaKey) {
        const active = items.find(it => it.key === this._activeMediaKey);
        if (active) this._loadActivePlayer(active);
      }
    },

    _refRow(it) {
      const row = document.createElement('div');
      row.className = 'ne-ref-row';
      const inlineMedia = it.media === 'video' || it.media === 'audio';
      if (it.media) row.classList.add('is-media');
      if (it.media) row.classList.add('is-' + it.media);
      row.dataset.key = it.key;
      if (it.kind === 'att') row.dataset.attId = it.att.id;
      const isActive = inlineMedia && it.key === this._activeMediaKey;

      let icon = '📎';
      if (it.media === 'video') icon = '🎬';
      else if (it.media === 'audio') icon = '🎵';
      else if (it.media === 'meeting') icon = '🎞️';
      else if (it.isDir) icon = '📁';
      else if (it.kind === 'url') icon = '🔗';
      else icon = iconFor(it.name);

      const meta = it.kind === 'url' ? 'URL' : (it.isDir ? '' : formatSize(it.size));

      const head = document.createElement('div');
      head.className = 'ne-ref-head';
      head.innerHTML =
        '<span class="ne-ref-icon">' + icon + '</span>' +
        '<span class="ne-ref-name">' + esc(it.name) + '</span>' +
        (meta ? '<span class="ne-ref-meta">' + meta + '</span>' : '') +
        '<span class="ne-ref-spacer"></span>';

      if (inlineMedia) {
        if (isActive) {
          const badge = document.createElement('span');
          badge.className = 'ne-ref-state';
          badge.textContent = window.i18n?.t('notebook.refs.playing') || '播放中';
          head.appendChild(badge);
        } else {
          const play = document.createElement('button');
          play.type = 'button';
          play.className = 'ne-ref-play';
          play.textContent = '▶ ' + (window.i18n?.t('notebook.refs.play') || '播放');
          play.addEventListener('click', (e) => {
            e.stopPropagation();
            this._activeMediaKey = it.key;
            this._renderRefs();
          });
          head.appendChild(play);
        }
      } else if (it.kind === 'url') {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'ne-ref-play';
        open.textContent = '▶ ' + (window.i18n?.t('notebook.refs.openPlay') || '播放');
        open.addEventListener('click', (e) => {
          e.stopPropagation();
          window.electronAPI.openExternal?.(it.url);
        });
        head.appendChild(open);
      }

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ne-ref-remove';
      rm.title = window.i18n?.t('common.remove') || '移除';
      rm.textContent = '✕';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        this._removeRefItem(it);
      });
      head.appendChild(rm);
      row.appendChild(head);

      if (inlineMedia) {
        if (!isActive) {
          row.addEventListener('click', () => {
            this._activeMediaKey = it.key;
            this._renderRefs();
          });
        }
      } else if (it.kind === 'url') {
        row.addEventListener('click', () => window.electronAPI.openExternal?.(it.url));
      } else if (it.kind === 'ref') {
        row.classList.add('ne-ref-openable');
        row.title = window.i18n?.t('notebook.editor.openHint') || '双击打开';
        row.addEventListener('dblclick', () =>
          window.electronAPI.doclib.openPath(it.path));
      } else if (it.kind === 'att') {
        row.classList.add('ne-ref-openable');
        row.title = window.i18n?.t('notebook.editor.openHint') || '双击打开';
        row.addEventListener('dblclick', () =>
          window.electronAPI.notebookExtras.openAttachment(it.att.id));
      }

      if (isActive) {
        const wrap = document.createElement('div');
        wrap.className = 'ne-ref-player-wrap';
        const media = document.createElement(it.media);
        media.className = 'ne-ref-player';
        media.setAttribute('controls', '');
        media.setAttribute('preload', 'metadata');
        media.addEventListener('error', () => {
          window.App?.showToast?.(
            window.i18n?.t('notebook.refs.cannotPlay') ||
            '无法播放：可能缺少该格式的解码器', 'error');
        });
        wrap.appendChild(media);
        row.appendChild(wrap);
      }
      return row;
    },

    _removeRefItem(it) {
      if (it.kind === 'att') {
        this._attachments = this._attachments.filter(a => a.id !== it.att.id);
      } else if (it.kind === 'ref') {
        this._fileRefs = this._fileRefs.filter(r => r.path !== it.path);
      } else if (it.kind === 'url') {
        this._urlRefs = this._urlRefs.filter(u => u.url !== it.url);
      }
      this._renderRefs();
      this._scheduleAutoSave();
    },

    async _loadActivePlayer(it) {
      const el = this.$('neAttachments').querySelector('.ne-ref-player');
      if (!el) return;
      try {
        let url = '';
        if (it.kind === 'att') url = await this._objectUrlForAtt(it.att);
        else if (it.kind === 'ref') url = await this._objectUrlForLocal(it.path, it.name);
        if (url) el.src = url;
      } catch (e) { /* media unavailable */ }
    },

    /* 附件媒体 → Blob URL（同次录音直接用 Blob，否则按 id 取字节） */
    async _objectUrlForAtt(att) {
      if (att._blob instanceof Blob) {
        const u = URL.createObjectURL(att._blob);
        this._objectUrls.push(u);
        return u;
      }
      const r = await window.electronAPI.notebookExtras.attachmentBytes(att.id);
      if (!r?.success || !r.data?.bytes) return '';
      const mt = mimeForName(att.name) || r.data.mime || '';
      const blob = new Blob([r.data.bytes], { type: mt });
      const u = URL.createObjectURL(blob);
      this._objectUrls.push(u);
      return u;
    },

    /* 零拷贝本地媒体：经主进程读取字节（pathGuard 校验）→ 指定 MIME 的 Blob URL */
    async _objectUrlForLocal(filePath, name) {
      const r = await window.electronAPI.doclib.mediaBytes(filePath);
      const d = r?.ok ? r.data : r;
      if (!d?.bytes) return '';
      const mt = mimeForName(name) || d.mime || '';
      const blob = new Blob([d.bytes], { type: mt });
      const u = URL.createObjectURL(blob);
      this._objectUrls.push(u);
      return u;
    },

    _revokeObjectUrls() {
      this._objectUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} });
      this._objectUrls = [];
    },

    // ============================================================
    // 客户 / 阶段 元数据（对齐 Live Note Workspace）
    // ============================================================

    async _populateLiveMeta(note) {
      const customerInput = this.$('neCustomerSel');
      const customerList = this.$('neCustomerList');
      const stageInput = this.$('neStageSel');
      const stageList = this.$('neStageList');
      customerList.innerHTML = '';
      stageList.innerHTML = '';

      // 客户：来自文档库动态挖掘的顶层客户目录（可很多 → 用 datalist 支持输入搜索）
      let customers = [];
      try {
        const r = await window.electronAPI.doclib.customers();
        if (r?.ok) customers = r.data || [];
      } catch (e) { customers = []; }
      customers.forEach(c => {
        const o = document.createElement('option');
        o.value = c.name || c;
        customerList.appendChild(o);
      });
      customerInput.value = note?.customer || '';

      // 阶段：合并 taxonomy 项目阶段 / 产品阶段
      let stages = [];
      try {
        const cfg = await window.electronAPI.doclib.getConfig();
        const tax = cfg?.data?.taxonomy || {};
        stages = [...new Set([...(tax.projectStages || []), ...(tax.productStages || [])])];
      } catch (e) { stages = []; }
      stages.forEach(s => {
        const o = document.createElement('option');
        o.value = s;
        stageList.appendChild(o);
      });
      stageInput.value = note?.stage || '';
    },

    // ============================================================
    // 富文本失焦：自动识别（仅补空字段）→ 静默保存（不跳页）
    // ============================================================

    _onEditorBlur() {
      clearTimeout(this._blurTimer);
      this._blurTimer = setTimeout(() => {
        (async () => {
          try {
            // 正文有内容就必须落脏：不能依赖 800ms 输入防抖是否已触发，否则切页会丢刚输入的文字
            if (this._editor && this._editor.getText().trim()) this._dirty = true;
            await this._runAutoEnrich();
            await this._silentSave();
          } catch (e) { console.error('[NoteCompose] blur auto flow failed:', e); }
        })();
      }, 450);
    },

    /** 任何新增知识（正文 / 文件 / 录音 / URL / 元数据）都标记脏并防抖触发自动保存 */
    _scheduleAutoSave() {
      if (this._mounting) return;
      this._dirty = true;
      clearTimeout(this._autoSaveT);
      this._autoSaveT = setTimeout(() => { this._persist().catch(() => {}); }, 700);
    },

    /** 正文变化后防抖调用 LLM 补全（标题 / 客户 / 阶段 / 标签） */
    _scheduleAutoEnrich() {
      if (this._mounting) return;
      clearTimeout(this._autoEnrichT);
      this._autoEnrichT = setTimeout(() => {
        (async () => { try { await this._runAutoEnrich(); } catch (e) {} })();
      }, 1300);
    },

    /** 仅在标题/客户/阶段/标签为空时调用 LLM 补全；已填字段不覆盖，省 token */
    async _runAutoEnrich() {
      // 并发去重：防抖触发与返回前兜底共用同一个在途 Promise
      if (this._enrichInflight) return this._enrichInflight;
      this._enrichInflight = (async () => {
      if (!this._editor) return;
      const title = this.$('neTitle').value.trim();
      const text = this._editor.getText().trim();
      const customer = this.$('neCustomerSel').value.trim();
      const stage = this.$('neStageSel').value.trim();
      const tagsRaw = this.$('neTagInput').value.trim();
      const needTitle = !title;
      const needMeta = !customer || !stage;
      const needTags = !tagsRaw;
      if (!text && !title) return;
      if (!needTitle && !needMeta && !needTags) return;

      try {
        const r = await window.electronAPI.doclib.classifyNote({ title, text });
        const d = r?.ok ? r.data : r;
        if (!d || d.unavailable || d.parseFailed) return;
        let changed = false;
        if (needTitle && d.title) { this.$('neTitle').value = d.title; changed = true; }
        if (needMeta) {
          if (!customer && d.customer) { this.$('neCustomerSel').value = d.customer; changed = true; }
          if (!stage && d.stage) { this.$('neStageSel').value = d.stage; changed = true; }
          if (d.category) {
            const catSel = this.$('neCategory');
            if (![...catSel.options].some(o => o.value === d.category)) {
              const o = document.createElement('option');
              o.value = o.textContent = d.category;
              catSel.appendChild(o);
            }
            // 仅在默认 general 时回填，避免覆盖用户选择
            if (catSel.value === 'general') { catSel.value = d.category; changed = true; }
          }
        }
        // LLM 自动生成标签：仅在标签为空时填入，不覆盖用户标签
        if (needTags && Array.isArray(d.tags) && d.tags.length) {
          this.$('neTagInput').value = d.tags.slice(0, 8).join(', ');
          changed = true;
        }
        if (changed) this._scheduleAutoSave();
      } catch (e) { /* LLM 不可用：保留手工，静默 */ }
      })();
      try { await this._enrichInflight; } finally { this._enrichInflight = null; }
    },

    /**
     * 返回前兜底：若标题/客户/阶段/标签仍有空缺，等待一次 LLM 补全（最多 2.5s），
     * 确保「写完记事本项后自动打标签」不依赖手速；正常情况下防抖早已完成，立即返回。
     */
    async _ensureEnrichBeforeExit() {
      if (!this._editor) return;
      const text = this._editor.getText().trim();
      if (!text) return;
      const missing =
        !this.$('neTitle').value.trim() ||
        !this.$('neCustomerSel').value.trim() ||
        !this.$('neStageSel').value.trim() ||
        !this.$('neTagInput').value.trim();
      if (!missing) return;
      const enrich = this._enrichInflight || this._runAutoEnrich();
      await Promise.race([
        enrich,
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    },

    // ============================================================
    // 全域粘贴：文件 / 多媒体 / URL（capture 阶段，正文内外统一）
    // ============================================================

    _onGlobalPaste(e) {
      if (this.$('noteEditorView').classList.contains('hidden')) return;
      const cd = e.clipboardData;
      if (!cd) return;

      const files = [...(cd.files || [])];
      const text = cd.getData('text/plain') || '';
      const html = cd.getData('text/html') || '';
      // 富文本里的锚文本（如飞书复制的「【火山引擎-豆包搜索】内部OnePage|FAQ」）优先作为显示名；
      // HTML-only 剪贴板（纯文本无 URL）时由锚链接补齐待处理 URL
      const titles = PasteLinks.anchorTitles(html);
      const urls = PasteLinks.mergeAnchorUrls(PasteLinks.extractUrls(text), titles);

      // 本地项（Electron 为 File 提供绝对路径 .path，含文件夹）→ 零拷贝引用
      const localPaths = files.map(f => f.path).filter(Boolean);
      // 无 .path 的原始 Blob（截图 / 其它 App 数据流）→ 复制为附件
      const blobFiles = files.filter(f => !f.path && f.size > 0);

      const hasFiles = localPaths.length > 0 || blobFiles.length > 0;
      // 仅「含文件」时阻止默认粘贴（避免二进制落进正文）；纯链接放行，
      // 让链接文字照常进入编辑区，同时下方引用区保留链接卡片
      if (hasFiles) {
        e.preventDefault();
        e.stopPropagation();
      }
      urls.forEach(u => this._handleUrl(u, titles.get(u)));

      if (localPaths.length) this._ingestLocalPaths(localPaths).catch(() => {});
      blobFiles.forEach(f => this._handlePastedFile(f));

      // 文件夹粘贴时 cd.files 可能为空：从系统剪贴板兜底补读（纯空粘贴才尝试）
      if (!files.length && !text.trim()) this._ingestClipboardFolders();
    },

    /** 读取系统剪贴板中复制的文件 / 文件夹（兜底，主要覆盖文件夹） */
    async _ingestClipboardFolders() {
      try {
        const r = await window.electronAPI.doclib.clipboardPaths();
        const paths = r?.ok ? r.data.paths : (r?.paths || []);
        if (paths && paths.length) await this._ingestLocalPaths(paths);
      } catch (e) { /* unavailable */ }
    },

    /** 绝对路径 → hash/目录信息 → 零拷贝合并进引用区 */
    async _ingestLocalPaths(paths) {
      const r = await window.electronAPI.doclib.hashFiles(paths);
      const refs = r?.ok ? r.data.refs : (r?.refs || []);
      if (refs && refs.length) this._mergeRefs(refs);
    },

    /** 解析 URL 名称并加入引用（自动带入文件名 / 会议录屏分类） */
    async _handleUrl(rawUrl, preferredName) {
      const url = String(rawUrl || '').trim();
      if (!url) return;
      const existing = this._urlRefs.find(x => x.url === url);
      if (existing) {
        // 已存在同链接：仅在名称还是 URL 时用锚文本补全
        const preferred = String(preferredName || '').trim();
        if (preferred && existing.name === url) {
          existing.name = preferred;
          this._renderRefs();
          this._scheduleAutoSave();
        }
        return;
      }
      // 先落引用（立即可见），正式标题后台解析后回填，粘贴过程不等待网络
      const ref = PasteLinks.makeUrlRef(url, preferredName);
      this._urlRefs.push(ref);
      this._renderRefs();
      this._scheduleAutoSave();

      try {
        const r = await window.electronAPI.doclib.resolveUrl(url);
        const d = r?.ok ? r.data : r;
        if (!PasteLinks.shouldApplyResolvedName(ref, d, url)) return;
        ref.name = String(d.name).trim();
        this._renderRefs();
        this._scheduleAutoSave();
      } catch (e) { /* 解析失败保留回退名 */ }
    },

    // ============================================================
    // 零拷贝链接本地原文件
    // ============================================================

    async _pickLocalFiles() {
      try {
        const r = await window.electronAPI.doclib.pickFiles();
        if (r?.ok && !r.data.canceled) this._mergeRefs(r.data.refs || []);
      } catch (e) {
        console.error('[NoteCompose] pick files failed:', e);
      }
    },

    async _dropLocalFiles(dataTransfer) {
      const files = dataTransfer ? [...dataTransfer.files] : [];
      // Electron 为每个 File 暴露绝对路径 .path
      const paths = files.map(f => f.path).filter(Boolean);
      if (!paths.length) return;
      try {
        const r = await window.electronAPI.doclib.hashFiles(paths);
        const refs = r?.ok ? r.data.refs : (r?.refs || []);
        this._mergeRefs(refs);
      } catch (e) {
        console.error('[NoteCompose] drop files failed:', e);
      }
    },

    _mergeRefs(refs) {
      let added = 0;
      for (const ref of refs) {
        if (!ref?.path) continue;
        if (this._fileRefs.some(x => x.path === ref.path)) continue;
        this._fileRefs.push({
          path: ref.path, name: ref.name, size: ref.size, hash: ref.hash,
          isDir: !!ref.isDir,
          addedAt: new Date().toISOString(),
        });
        added++;
      }
      if (added) {
        this._renderRefs();
        this._scheduleAutoSave();
        window.App?.showToast?.(
          (window.i18n?.t('doclib.linkedN') || '已链接 {n} 个原文件').replace('{n}', added),
          'success');
      }
    },

    // ============================================================
    // 导出为 Markdown
    // ============================================================

    async _exportNote() {
      if (!this._editor) return;
      const title = this.$('neTitle').value.trim() ||
        (window.i18n?.t('notebook.editor.untitled') || '未命名');
      const text = this._editor.getText().trim();
      const customer = this.$('neCustomerSel').value;
      const stage = this.$('neStageSel').value;
      const lines = ['# ' + title, ''];
      if (customer || stage) {
        lines.push('> ' + [customer, stage].filter(Boolean).join(' · ') +
          (this.$('neConfidential').checked ? ' · Confidential' : ''), '');
      }
      lines.push(text, '');
      if (this._fileRefs.length) {
        lines.push('## ' + (window.i18n?.t('doclib.tabNotes') || 'Linked files'));
        this._fileRefs.forEach(r => lines.push('- [' + r.name + '](' + r.path + ')'));
      }
      try {
        const r = await window.electronAPI.notebookExtras.exportNote({
          defaultName: title, markdown: lines.join('\n'),
        });
        if (r?.success && r.exported) {
          window.App?.showToast?.(
            window.i18n?.t('notebook.editor.exported') || '已导出', 'success');
        }
      } catch (e) {
        console.error('[NoteCompose] export failed:', e);
      }
    },

    // ============================================================
    // DrawNote：调用 dsh drawnote skill 把笔记生成精美图片
    // ============================================================

    async _drawNote() {
      if (!this._editor) return;
      const title = this.$('neTitle').value.trim();
      const text = this._editor.getText().trim();
      if (!text || text.length < 20) {
        window.App?.showToast?.(
          window.i18n?.t('notebook.editor.drawNoteTooShort') || '笔记内容过少，无法生成图片', 'warning');
        return;
      }
      if (typeof window.App?.drawNoteFromText !== 'function') {
        window.App?.showToast?.('DrawNote unavailable', 'error');
        return;
      }
      // 防止重复点击：编排期间禁用按钮
      const btn = this.$('neDrawNoteBtn');
      if (btn) btn.disabled = true;
      try {
        await window.App.drawNoteFromText({ title, text, noteId: this._editingId || null });
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    // ============================================================
    // 在线录音 + 实时转译（复用 ASR IPC 与 voiceRecorder）
    // ============================================================

    _injectRecorderUI() {
      // 顶栏麦克风按钮（插入到顶栏最右侧，spacer 之后）
      if (this.$('neRecordBtn')) return;
      const topbar = this.$('noteEditorView').querySelector('.ne-topbar');
      const spacer = topbar.querySelector('.ne-topbar-spacer');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ne-record-btn';
      btn.id = 'neRecordBtn';
      btn.title = window.i18n?.t('notebook.rec.start') || '在线录音并转译';
      btn.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>' +
        '<path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>';
      btn.addEventListener('click', () => this._startRecording());
      if (spacer && spacer.nextSibling) topbar.insertBefore(btn, spacer.nextSibling);
      else topbar.appendChild(btn);

      // 录音面板（插入到正文编辑器前）
      const editor = this.$('neEditor');
      const dock = document.createElement('div');
      dock.className = 'ne-rec-dock hidden';
      dock.id = 'neRecDock';
      dock.innerHTML =
        '<div class="ne-rec-head">' +
          '<span class="ne-rec-dot"></span>' +
          '<span class="ne-rec-timer">00:00</span>' +
          '<span class="ne-rec-title">' + (window.i18n?.t('notebook.rec.title') || '在线录音 · 实时转译') + '</span>' +
          '<span class="ne-rec-spacer"></span>' +
          '<button type="button" class="ne-rec-stop">' + (window.i18n?.t('notebook.rec.stop') || '停止并转写') + '</button>' +
          '<button type="button" class="ne-rec-cancel">' + (window.i18n?.t('common.cancel') || '取消') + '</button>' +
        '</div>' +
        '<div class="ne-rec-live"></div>';
      dock.querySelector('.ne-rec-stop').addEventListener('click', () => this._finishRecording(true));
      dock.querySelector('.ne-rec-cancel').addEventListener('click', () => this._finishRecording(false));
      editor.parentNode.insertBefore(dock, editor);
    },

    /** 打开新建/编辑时重置录音面板，取消任何遗留录音 */
    _resetRecorderUI() {
      if (this._rec?.active) { this._finishRecording(false); }
      const dock = this.$('neRecDock');
      if (dock) { dock.classList.add('hidden'); dock.querySelector('.ne-rec-live').textContent = ''; }
      const rb = this.$('neRecordBtn');
      if (rb) rb.classList.remove('active', 'disabled');
      this._rec = null;
    },

    async _startRecording() {
      if (this._rec?.active) return;
      const E = window.electronAPI;
      if (!E?.asrStart || !window.voiceRecorder) {
        window.App?.showToast?.(window.i18n?.t('notebook.rec.unavailable') || '当前环境不支持录音', 'error');
        return;
      }

      const rec = { active: true, startAt: Date.now(), timer: 0, final: '', partial: '',
                    asrStarted: false, recorderStarted: false };
      this._rec = rec;

      const dock = this.$('neRecDock');
      const live = dock.querySelector('.ne-rec-live');
      const timerEl = dock.querySelector('.ne-rec-timer');
      live.textContent = '';
      dock.classList.remove('hidden');
      this.$('neRecordBtn').classList.add('active');

      rec.timer = setInterval(() => {
        const sec = Math.floor((Date.now() - rec.startAt) / 1000);
        timerEl.textContent =
          String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
      }, 500);

      // 火山每帧返回整场累积全文、腾讯为分片增量；统一使用主进程给出的
      // accumulatedText（已稳定全文）与 preview（含未稳定部分）渲染，
      // 否则累积全文会被当成增量反复追加，出现大段重复文字
      E.onASRResult((data) => {
        const acc = typeof data.accumulatedText === 'string' ? data.accumulatedText : null;
        if (acc !== null) {
          rec.final = acc;
          rec.partial = '';
          const p = typeof data.preview === 'string' && data.preview ? data.preview : acc;
          live.textContent = p.trim();
        } else if (data.isFinal) { // 兼容旧主进程：按增量追加
          rec.final += data.text;
          rec.partial = '';
          live.textContent = rec.final.trim();
        } else {
          rec.partial = data.text;
          live.textContent = (rec.final + rec.partial).trim();
        }
      });
      E.onASRError((data) => {
        console.error('[NoteCompose] ASR error:', data.message);
        this._finishRecording(false, data.message);
      });

      let result;
      try {
        result = await E.asrStart({});
      } catch (e) { result = { success: false, error: e.message }; }

      if (!result?.success) {
        this._teardownRecorder();
        dock.classList.add('hidden');
        this.$('neRecordBtn').classList.remove('active');
        window.App?.showToast?.(result?.error || (window.i18n?.t('notebook.rec.asrFail') || '转译服务启动失败'), 'error');
        this._rec = null;
        return;
      }
      rec.asrStarted = true;

      window.voiceRecorder.onChunk = (buf) => {
        try { E.asrAudioChunk(new Uint8Array(buf)).catch(() => {}); } catch (e) {}
      };
      try {
        await window.voiceRecorder.start();
        rec.recorderStarted = true;
      } catch (e) {
        window.App?.showToast?.(
          (window.i18n?.t('notebook.rec.micFail') || '麦克风启动失败') + ': ' + e.message, 'error');
        this._finishRecording(false);
      }
    },

    /** 停止并收尾；commit=true 则落盘录音 + 插入转写文本 */
    async _finishRecording(commit, errMsg) {
      const rec = this._rec;
      if (!rec || !rec.active) return;
      rec.active = false;

      const E = window.electronAPI;
      let blob = null;
      if (rec.recorderStarted && window.voiceRecorder) {
        try { blob = await window.voiceRecorder.stop(); } catch (e) {}
      }
      let stopRes = null;
      if (rec.asrStarted) {
        try { stopRes = await E.asrStop(); } catch (e) {}
      }
      try { E.removeASRListeners(); } catch (e) {}
      clearInterval(rec.timer);

      const transcript = (stopRes?.text || rec.final || '').trim();

      const dock = this.$('neRecDock');
      if (dock) dock.classList.add('hidden');
      this.$('neRecordBtn')?.classList.remove('active');
      this._rec = null;

      if (!commit) {
        if (errMsg) window.App?.showToast?.(errMsg, 'error');
        return;
      }

      // 1) 录音落盘为音频附件，加入可播放芯片
      if (blob) {
        try {
          const name = 'rec-' + Date.now() + '.webm';
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const saved = await E.notebookExtras.saveAttachment({ name, ext: 'webm', bytes });
          if (saved.success) {
            const att = saved.attachment;
            att._blob = blob;
            this._attachments.push(att);
            this._renderRefs();
            this._scheduleAutoSave();
          }
        } catch (e) { console.error('[NoteCompose] save rec failed:', e); }
      }

      // 2) 转写文本插入正文
      if (transcript) {
        const html = '<p class="ne-transcript">' +
          esc(transcript).replace(/\r?\n/g, '<br>') + '</p>';
        this._insertHtmlAtCursor(html);
        window.App?.showToast?.(
          (window.i18n?.t('notebook.rec.transcribed') || '已转写') + ' ' + transcript.length + ' ' +
          (window.i18n?.t('notebook.rec.chars') || '字'), 'success');
      } else {
        window.App?.showToast?.(window.i18n?.t('notebook.rec.empty') || '未识别到语音内容', 'error');
      }
    },

    /** 异常路径的最小收尾（不触发提交） */
    async _teardownRecorder() {
      const rec = this._rec;
      if (!rec) return;
      clearInterval(rec.timer);
      if (rec.recorderStarted && window.voiceRecorder) {
        try { await window.voiceRecorder.stop(); } catch (e) {}
      }
      if (rec.asrStarted) {
        try { await window.electronAPI.asrStop(); } catch (e) {}
      }
      try { window.electronAPI.removeASRListeners(); } catch (e) {}
    },

    // ------------------------------------------------------------
    // 显示 / 隐藏
    // ------------------------------------------------------------
    _show() {
      ['calendarView', 'notebookView', 'knowledgeView', 'documentsView',
       'insightView', 'aiAssistantView', 'audioKnowledgeView',
       'taskComposeView', 'vaultView', 'doclibView', 'deckView'].forEach(id =>
        document.getElementById(id)?.classList.add('hidden'));
      document.getElementById('akAudio')?.pause();
      this.$('noteEditorView').classList.remove('hidden');
      document.querySelectorAll('.view-tab').forEach(t => t.classList.remove('active'));
      const dn = document.querySelector('.date-navigator');
      if (dn) dn.style.display = 'none';
      window.App?._setCurrentViewName?.('note-editor');
      setTimeout(() => this.$('neTitle').focus(), 40);
    },

    /** 返回按钮：先立即保存正文（不依赖 LLM），再尝试补全元数据并二次落盘，最后回到来源列表 */
    async _cancel() {
      clearTimeout(this._blurTimer);
      clearTimeout(this._autoSaveT);
      // 1) 无条件先落盘：即使从未触发过防抖保存（刚输入就返回）、或 LLM 不可用，正文也不会丢
      try { await this._persist(); } catch (e) { console.error('[NoteCompose] exit save failed:', e); }
      // 2) 确有编辑时才做元数据补全（写过 → 兜底等一次，≤2.5s），补全产生的改动再落盘
      if (this._dirty) {
        try { await this._ensureEnrichBeforeExit(); } catch (_) {}
        clearTimeout(this._autoSaveT);
        try { await this._persist(); } catch (e) { /* ignore */ }
      }
      this._returnToList();
    },

    _returnToList() {
      window.NoteMediaGuard?.pauseAll?.();
      this._resetRecorderUI();
      this._revokeObjectUrls();
      clearTimeout(this._blurTimer);
      clearTimeout(this._autoSaveT);
      if (this._editor) { this._editor.destroy(); this._editor = null; }
      this.$('noteEditorView').classList.add('hidden');
      // 保险箱内笔记：返回到保险箱，而不是记事本
      if (this._vault) {
        this._vault = false;
        this._vaultId = null;
        const vtab = document.querySelector('.view-tab[data-view="vault"]');
        if (vtab) vtab.click();
        else window.VaultView?.show();
        return;
      }
      const tab = document.querySelector('.view-tab[data-view="notebook"]');
      if (tab) tab.click();
      else window.Calendar?.renderNotebookView?.();
    },

    // ------------------------------------------------------------
    // 保存（静默保存不跳页；返回时也复用同一持久化）
    // ------------------------------------------------------------

    /** 组装当前编辑数据 */
    _buildPayload() {
      if (!this._editor) return null;
      const text = this._editor.getText().trim();
      const normalized = this._normalizeHtml(this._editor.getHTML());

      // 附件以内存中的 _attachments 为准（移除操作会同步更新该数组）。
      // 不能按引用区 DOM 过滤：引用区折叠时只渲染前 N 项，未渲染的附件
      // 会在保存时被静默丢弃，磁盘文件随即变成无人引用的孤儿。
      const attachments = this._attachments.slice();

      const title = this.$('neTitle').value.trim();
      const category = this.$('neCategory').value || 'general';
      const tags = parseTags(this.$('neTagInput').value);

      const customer = this.$('neCustomerSel').value || '';
      const stage = this.$('neStageSel').value || '';
      const confidential = this.$('neConfidential').checked;

      return {
        title, content: text, htmlContent: normalized, category, tags, attachments,
        customer, stage, confidential,
        fileRefs: this._fileRefs, urlRefs: this._urlRefs,
      };
    },

    /** 持久化（add/update + 零拷贝关联）；返回保存后的 id，不跳页 */
    async _persist() {
      const payload = this._buildPayload();
      if (!payload) return null;
      const hasAny = payload.content || payload.title ||
        payload.attachments.length || payload.fileRefs.length || payload.urlRefs.length;
      if (!hasAny) return null;

      // 保险箱内笔记：仅刷新加密的内容/元数据；文件仍为零拷贝路径链接
      if (this._vault) {
        if (!this._vaultId) return null;
        try {
          await window.electronAPI.vault.updateNote({
            id: this._vaultId,
            title: payload.title,
            content: payload.content,
            payload: {
              htmlContent: payload.htmlContent,
              category: payload.category,
              tags: payload.tags,
              customer: payload.customer,
              stage: payload.stage,
              confidential: payload.confidential,
              fileRefs: payload.fileRefs,
              urlRefs: payload.urlRefs,
            },
          });
          this._dirty = false;
          return this._vaultId;
        } catch (e) {
          console.error('[NoteCompose] vault persist failed:', e);
          return null;
        }
      }

      try {
        let savedId = this._editingId;
        if (this._editingId) {
          await window.electronAPI.notebookUpdateNote(this._editingId, payload);
        } else {
          const r = await window.electronAPI.notebookAddNote(payload);
          savedId = r?.note?.id || null;
          this._editingId = savedId;
        }

        // 零拷贝关联：笔记 ↔ 本地原文件（主进程建边，供变更反向定位）
        if (savedId) {
          try {
            await window.electronAPI.doclib.syncRefs({
              noteId: savedId, noteTitle: payload.title, fileRefs: this._fileRefs,
            });
          } catch (e) { /* 关联失败不阻断保存 */ }
        }
        this._dirty = false;
        return savedId;
      } catch (e) {
        console.error('[NoteCompose] persist failed:', e);
        return null;
      }
    },

    /** 失焦静默保存：不弹 toast、不跳页、不抢焦点；无改动不落盘（防空挂载覆盖） */
    async _silentSave() {
      if (!this._dirty) return;
      await this._persist();
    },

    /**
     * 纯文本 → 安全 HTML：HTML 转义；空行分段（<p>），段内单换行 → <br>。
     * 用于只有 content、没有 htmlContent 的历史/剪贴板笔记，保证打开即可见、可编辑、
     * 再保存时正文不丢失。
     */
    _plainTextToHtml(text) {
      return String(text || '')
        .replace(/\r\n?/g, '\n')
        .split(/\n{2,}/)
        .map(s => s.trim())
        .filter(Boolean)
        .map(p => '<p>' + esc(p).replace(/\n/g, '<br>\n') + '</p>')
        .join('\n');
    },

    /** 去掉内联图片的 base64 src，仅保留附件 id 标记（src 在打开时回填） */
    _normalizeHtml(html) {
      const d = document.createElement('div');
      d.innerHTML = html || '';
      // 图片笔记的只读展示块不持久化（图片本身由 imagePath 承载）
      d.querySelectorAll('[data-note-image]').forEach(el => el.remove());
      d.querySelectorAll('img[data-attachment-id]').forEach(im => im.removeAttribute('src'));
      return d.innerHTML;
    },

    /** 为正文中的附件图片回填 dataURL */
    async _hydrateHtml(html) {
      const d = document.createElement('div');
      d.innerHTML = html || '';
      const imgs = [...d.querySelectorAll('img[data-attachment-id]')];
      for (const im of imgs) {
        const id = im.getAttribute('data-attachment-id');
        try {
          const r = await window.electronAPI.notebookExtras.attachmentDataUrl(id);
          if (r.success) im.setAttribute('src', r.dataUrl);
        } catch (e) { /* ignore */ }
      }
      return d.innerHTML;
    },

    // ============================================================
    // 文件夹
    // ============================================================

    async refreshFolders() {
      const wrap = this.$('notebookFolders');
      if (!wrap || !window.electronAPI) return;
      let folders = [];
      try {
        const r = await window.electronAPI.notebookExtras.listFolders();
        if (r.success) folders = r.folders || [];
      } catch (e) { folders = []; }

      if (!folders.length) {
        wrap.classList.add('hidden');
        wrap.innerHTML = '';
        return;
      }
      wrap.classList.remove('hidden');
      wrap.innerHTML = '';
      folders.forEach(f => wrap.appendChild(this._folderCard(f)));
    },

    _noteGlyph(note) {
      if (!note) return '📄';
      if (note.audioPath) return '🎙️';
      if (note.category === 'image' || note.imagePath) return '🖼️';
      const a = (note.attachments || []).find(x => !isImageName(x.name));
      if (a) return iconFor(a.name);
      return '📄';
    },

    _folderCard(f) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'nf-card';
      card.dataset.folderId = f.id;

      const grid = document.createElement('span');
      grid.className = 'nf-grid';
      (f.noteIds || []).slice(0, 9).forEach(nid => {
        const cell = document.createElement('span');
        cell.className = 'nf-cell';
        cell.textContent = this._noteGlyph(this._noteById(nid));
        grid.appendChild(cell);
      });

      const name = document.createElement('span');
      name.className = 'nf-name';
      name.textContent = f.name;

      const count = document.createElement('span');
      count.className = 'nf-count';
      count.textContent = (f.noteIds || []).length;

      card.append(grid, name, count);
      card.addEventListener('click', () => this.openFolder(f.id));
      return card;
    },

    /** 由两张卡片创建文件夹（拖放中部合并触发） */
    async createFolderWith(sourceId, targetId) {
      if (!sourceId || !targetId || sourceId === targetId) return;
      const r = await window.electronAPI.notebookExtras.createFolder({
        noteIds: [sourceId, targetId]
      });
      if (!r.success) throw new Error(r.error);
      await window.App.loadNotes(window.App._noteCurrentCategory);
    },

    async openFolder(folderId) {
      const list = await window.electronAPI.notebookExtras.listFolders();
      const folder = (list.folders || []).find(f => f.id === folderId);
      if (!folder) return;

      const overlay = document.createElement('div');
      overlay.className = 'nf-overlay';
      const sheet = document.createElement('div');
      sheet.className = 'nf-sheet';

      // 头部：名称编辑 + 关闭
      const head = document.createElement('div');
      head.className = 'nf-sheet-head';
      const nameInput = document.createElement('input');
      nameInput.className = 'nf-name-input';
      nameInput.value = folder.name;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'nf-sheet-close';
      closeBtn.textContent = '✕';
      head.append(nameInput, closeBtn);

      const rows = document.createElement('div');
      rows.className = 'nf-sheet-list';
      (folder.noteIds || []).forEach(nid => rows.appendChild(this._folderRow(folder.id, nid)));

      // 底部：删除文件夹（保留笔记）
      const foot = document.createElement('div');
      foot.className = 'nf-sheet-foot';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'nf-delete-btn';
      delBtn.textContent = window.i18n?.t('notebook.folder.delete') || '删除文件夹（保留笔记）';
      foot.appendChild(delBtn);

      const close = () => overlay.remove();
      closeBtn.addEventListener('click', close);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

      let renameTimer = null;
      nameInput.addEventListener('input', () => {
        clearTimeout(renameTimer);
        renameTimer = setTimeout(async () => {
          const name = nameInput.value.trim();
          if (!name) return;
          await window.electronAPI.notebookExtras.renameFolder({ folderId: folder.id, name });
          this.refreshFolders();
        }, 400);
      });

      delBtn.addEventListener('click', async () => {
        const ok = window.confirm(
          window.i18n?.t('notebook.folder.deleteConfirm') || '删除该文件夹？其中的笔记会保留并回到列表。');
        if (!ok) return;
        await window.electronAPI.notebookExtras.deleteFolder(folder.id);
        close();
        await window.App.loadNotes(window.App._noteCurrentCategory);
      });

      sheet.append(head, rows, foot);
      overlay.appendChild(sheet);
      document.body.appendChild(overlay);
    },

    _folderRow(folderId, noteId) {
      const note = this._noteById(noteId);
      const row = document.createElement('div');
      row.className = 'nf-row';
      row.dataset.noteId = noteId;

      const glyph = document.createElement('span');
      glyph.className = 'nf-row-glyph';
      glyph.textContent = this._noteGlyph(note);

      const title = document.createElement('span');
      title.className = 'nf-row-title';
      title.textContent = note ? (note.title || (note.content || '').slice(0, 40)) : noteId;

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'nf-row-edit';
      editBtn.textContent = '✏️';
      editBtn.title = window.i18n?.t('notebook.folder.editNote') || '编辑笔记';
      editBtn.addEventListener('click', () => {
        document.querySelector('.nf-overlay')?.remove();
        this.openEditor(noteId);
      });

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'nf-row-remove';
      rm.textContent = '✕';
      rm.title = window.i18n?.t('notebook.folder.remove') || '移出文件夹';
      rm.addEventListener('click', async () => {
        await window.electronAPI.notebookExtras.removeNoteFromFolder({ folderId, noteId });
        row.remove();
        // 空文件夹会被后端自动删除：无剩余行时关闭弹窗
        const overlay = document.querySelector('.nf-overlay');
        if (overlay && overlay.querySelectorAll('.nf-row').length === 0) {
          overlay.remove();
        }
        await window.App.loadNotes(window.App._noteCurrentCategory);
      });

      row.append(glyph, title, editBtn, rm);
      return row;
    }
  };

  function parseTags(str) {
    const seen = new Set();
    const out = [];
    String(str || '').split(/[,，\n]/).forEach(t => {
      const v = t.trim();
      if (v && !seen.has(v)) { seen.add(v); out.push(v); }
    });
    return out;
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  window.NoteCompose = NoteCompose;

  // 自注册并初始化（幂等）
  if (window.ModuleRegistry) {
    window.ModuleRegistry.register('noteCompose', NoteCompose, { order: 115 });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.ModuleRegistry.init('noteCompose'));
    } else {
      window.ModuleRegistry.init('noteCompose');
    }
  }
})();
