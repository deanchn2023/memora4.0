const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

// 记事本存储路径：打包后必须使用 userData 目录（ASAR 内只读）
const NOTEBOOK_PATH = path.join(app.getPath('userData'), 'notebook');

// 豆包交付物是 Agent 产出：未指定分类或落到默认「其他」时统一归入 Agent任务。
// 同时兼容标签与标题前缀两种来源（MCP 写入、豆包同步）。
const DOUBAO_ARTIFACT_TAG = '豆包交付物';
const DOUBAO_ARTIFACT_TITLE_RE = /^\s*\[豆包交付物\]/;

function isDoubaoArtifact(note) {
  if (!note) return false;
  if (Array.isArray(note.tags) && note.tags.includes(DOUBAO_ARTIFACT_TAG)) return true;
  return DOUBAO_ARTIFACT_TITLE_RE.test(String(note.title || ''));
}

// 确保目录存在
if (!fs.existsSync(NOTEBOOK_PATH)) {
  fs.mkdirSync(NOTEBOOK_PATH, { recursive: true });
}

class Notebook {
  constructor() {
    this.notes = [];
    this.customCategories = {};
    this.folders = [];
    this.loadNotes();
    this.loadCustomCategories();
    this.loadFolders();
  }

  loadNotes() {
    try {
      const file = path.join(NOTEBOOK_PATH, 'notes.json');
      if (fs.existsSync(file)) {
        const data = fs.readFileSync(file, 'utf8');
        this.notes = JSON.parse(data);
        // 迁移：为缺少 contentHash 的旧笔记补充 hash
        let needSave = false;
        for (const note of this.notes) {
          if (!note.contentHash && note.content) {
            note.contentHash = this._hashContent(note.content);
            needSave = true;
          }
          // 迁移：豆包交付物曾被 MCP 默认写入「其他」，统一修正为 Agent任务
          if (note.category === 'general' && isDoubaoArtifact(note)) {
            note.category = 'agent';
            needSave = true;
          }
        }
        if (needSave) this.saveNotes();
      } else {
        this.notes = [];
      }
    } catch (e) {
      console.error('[Notebook] Load error:', e);
      this.notes = [];
    }
  }

  loadCustomCategories() {
    try {
      const file = path.join(NOTEBOOK_PATH, 'categories.json');
      if (fs.existsSync(file)) {
        const data = fs.readFileSync(file, 'utf8');
        this.customCategories = JSON.parse(data);
      } else {
        this.customCategories = {};
      }
    } catch (e) {
      console.error('[Notebook] Load categories error:', e);
      this.customCategories = {};
    }
  }

  getCustomCategories() {
    return this.customCategories || {};
  }

  saveCustomCategories(categories) {
    this.customCategories = categories || {};
    try {
      const file = path.join(NOTEBOOK_PATH, 'categories.json');
      fs.writeFileSync(file, JSON.stringify(this.customCategories, null, 2));
    } catch (e) {
      console.error('[Notebook] Save categories error:', e);
    }
  }

  saveNotes() {
    try {
      const file = path.join(NOTEBOOK_PATH, 'notes.json');
      fs.writeFileSync(file, JSON.stringify(this.notes, null, 2));
    } catch (e) {
      console.error('[Notebook] Save error:', e);
    }
  }

  addNote(note) {
    // 图片类笔记：用 imageHash 做像素级去重（比文本 contentHash 更精准）
    if (note.category === 'image' && note.imageHash) {
      if (this._isDuplicateImage(note.imageHash)) {
        console.log('[Notebook] Duplicate image, skipping:', note.imageHash.substring(0, 8));
        return null;
      }
    }

    // 文本类笔记：全局 hash 去重（相同内容不重复添加）
    const contentHash = this._hashContent(note.content);
    if (note.category !== 'image' && this._isDuplicate(contentHash)) {
      console.log('[Notebook] Duplicate content, skipping:', contentHash.substring(0, 8));
      return null;
    }

    // 手动排序：新笔记 order 取当前最小值 -1（置顶）；无现成 order 时以当前时间戳为基准
    const orders = this.notes.map(n => typeof n.order === 'number' ? n.order : Infinity).filter(o => isFinite(o));
    const newOrder = typeof note.order === 'number'
      ? note.order
      : (orders.length ? Math.min(...orders) - 1 : Date.now());

    const newNote = {
      id: note.id || (Date.now().toString() + '-' + Math.random().toString(36).substr(2, 9)),
      content: note.content,
      htmlContent: note.htmlContent || null,
      title: note.title || this.extractTitle(note.content),
      aiSummary: note.aiSummary || null,
      category: isDoubaoArtifact(note) && (!note.category || note.category === 'general')
        ? 'agent'
        : (note.category || 'general'),
      tags: note.tags || [],
      pinned: note.pinned || false,
      renderMode: note.renderMode || 'richtext',
      audioPath: note.audioPath || null,
      audioDuration: note.audioDuration || 0,
      contentHash: contentHash,
      createdAt: note.createdAt || new Date().toISOString(),
      updatedAt: note.updatedAt || new Date().toISOString(),
      analyzed: note.analyzed || false,
      analysis: note.analysis || null,
      relatedTasks: note.relatedTasks || [],
      order: newOrder,
      attachments: Array.isArray(note.attachments) ? note.attachments : [],
      customer: note.customer || '',
      stage: note.stage || '',
      confidential: !!note.confidential,
      fileRefs: Array.isArray(note.fileRefs) ? note.fileRefs : [],
      urlRefs: Array.isArray(note.urlRefs) ? note.urlRefs : [],
      folderId: note.folderId || null
    };

    // 图片专属字段（纯图片笔记 或 图文混合笔记）
    if (note.category === 'image' || note.imagePath) {
      newNote.imagePath = note.imagePath || null;
      newNote.serverImagePath = note.serverImagePath || '';
      newNote.imageHash = note.imageHash || null;
      newNote.imageWidth = note.imageWidth || null;
      newNote.imageHeight = note.imageHeight || null;
    }
    
    this.notes.unshift(newNote);
    this.saveNotes();
    return newNote;
  }

  /**
   * 计算内容的 SHA-256 hash（trim 后计算，忽略首尾空白差异）
   */
  _hashContent(content) {
    const trimmed = (content || '').trim();
    return crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex');
  }

  /**
   * 检查是否已存在相同 hash 的记事项（全局去重，不限日期）
   */
  _isDuplicate(contentHash) {
    if (!contentHash) return false;
    return this.notes.some(note => {
      const noteHash = note.contentHash || this._hashContent(note.content);
      return noteHash === contentHash;
    });
  }

  /**
   * 检查是否已存在相同 imageHash 的图片记事项（像素级去重）
   */
  _isDuplicateImage(imageHash) {
    if (!imageHash) return false;
    return this.notes.some(note => note.imageHash === imageHash);
  }

  extractTitle(content) {
    if (!content || !content.trim()) return '无标题';
    const lines = content.split('\n').filter(line => line.trim());
    if (lines.length === 0) return '无标题';

    // 尝试从内容中提取有意义的标题
    const firstLine = lines[0].trim();

    // 如果第一行是 markdown 标题语法，提取标题文字
    const mdHeaderMatch = firstLine.match(/^#{1,6}\s+(.+)/);
    if (mdHeaderMatch) {
      return mdHeaderMatch[1].substring(0, 50) + (mdHeaderMatch[1].length > 50 ? '...' : '');
    }

    // 如果内容很短（≤30字），直接用原文
    if (firstLine.length <= 30) {
      return firstLine;
    }

    // 尝试提取句号/问号前的核心内容作为标题
    const sentenceEnd = firstLine.search(/[。！？？\.\!\?]/);
    if (sentenceEnd > 0 && sentenceEnd <= 50) {
      return firstLine.substring(0, sentenceEnd + 1);
    }

    // 提取前50字但在逗号/分号处断句，避免截断词语
    let truncated = firstLine.substring(0, 50);
    const lastPunct = Math.max(truncated.lastIndexOf('，'), truncated.lastIndexOf('；'), truncated.lastIndexOf('、'), truncated.lastIndexOf(' '));
    if (lastPunct > 15) {
      truncated = truncated.substring(0, lastPunct);
    }
    return truncated + (firstLine.length > truncated.length ? '...' : '');
  }

  searchNotes(query) {
    if (!query) return this.notes;
    
    const lowerQuery = query.toLowerCase();
    return this.notes.filter(note => 
      note.title.toLowerCase().includes(lowerQuery) ||
      note.content.toLowerCase().includes(lowerQuery) ||
      note.tags.some(tag => tag.toLowerCase().includes(lowerQuery))
    );
  }

  /**
   * v3.1: 语义搜索（向量检索 + 关键词降级）
   * 由前端 app.js 调用 electronAPI.vectorSearchNotes，此处保留 keyword 版作为降级
   */
  getAllNotes() {
    // 置顶笔记排在前面
    return [...this.notes].sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      return 0;
    });
  }

  getAllTags() {
    const tagSet = new Set();
    this.notes.forEach(note => {
      (note.tags || []).forEach(tag => tagSet.add(tag));
    });
    return Array.from(tagSet).sort();
  }

  getNotesByTag(tag) {
    if (!tag) return this.notes;
    return this.notes.filter(note => (note.tags || []).includes(tag));
  }

  getRelatedNotes(noteId, limit = 3) {
    const note = this.getNoteById(noteId);
    if (!note || !note.content) return [];
    
    const keywords = (note.title + ' ' + (note.tags || []).join(' ')).toLowerCase().split(/\s+/).filter(w => w.length > 1);
    const others = this.notes.filter(n => n.id !== noteId);
    
    // 最大可能得分（所有关键词匹配 + 所有标签共享）
    const maxPossible = Math.max(keywords.length + (note.tags || []).length * 3, 1);
    
    const scored = others.map(other => {
      let score = 0;
      const otherText = (other.title + ' ' + other.content).toLowerCase();
      keywords.forEach(kw => {
        if (otherText.includes(kw)) score++;
      });
      // 共同标签加分
      const sharedTags = (note.tags || []).filter(t => (other.tags || []).includes(t)).length;
      score += sharedTags * 3;
      // 计算相似度百分比
      const percentage = Math.min(Math.round(score / maxPossible * 100), 100);
      return { note: other, score, percentage };
    }).filter(s => s.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
    
    return scored.map(s => ({ ...s.note, _relatedScore: s.score, _relatedPercentage: s.percentage }));
  }

  getNotesByCategory(category) {
    if (!category || category === 'all') return this.notes;
    return this.notes.filter(note => note.category === category);
  }

  getNoteById(id) {
    return this.notes.find(note => note.id === id);
  }

  updateNote(id, updates) {
    const index = this.notes.findIndex(note => note.id === id);
    if (index !== -1) {
      this.notes[index] = {
        ...this.notes[index],
        ...updates,
        updatedAt: new Date().toISOString()
      };
      this.saveNotes();
      return this.notes[index];
    }
    return null;
  }

  deleteNote(id) {
    const index = this.notes.findIndex(note => note.id === id);
    if (index !== -1) {
      const deleted = this.notes.splice(index, 1)[0];
      this.saveNotes();
      return deleted;
    }
    return null;
  }
  
  deleteNotesByCategory(category) {
    const initialLength = this.notes.length;
    this.notes = this.notes.filter(note => note.category !== category);
    const deletedCount = initialLength - this.notes.length;
    this.saveNotes();
    return deletedCount;
  }

  // ========== 文件夹（iPhone 式分组） ==========

  loadFolders() {
    try {
      const file = path.join(NOTEBOOK_PATH, 'folders.json');
      this.folders = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    } catch (e) {
      console.error('[Notebook] Load folders error:', e);
      this.folders = [];
    }
  }

  saveFolders() {
    try {
      fs.writeFileSync(path.join(NOTEBOOK_PATH, 'folders.json'), JSON.stringify(this.folders, null, 2));
    } catch (e) {
      console.error('[Notebook] Save folders error:', e);
    }
  }

  listFolders() {
    return this.folders;
  }

  getFolderById(id) {
    return this.folders.find(f => f.id === id) || null;
  }

  /** 创建文件夹并把给定笔记纳入；返回新文件夹 */
  createFolder(noteIds = [], name = '') {
    const id = 'folder-' + Date.now() + '-' + Math.random().toString(36).substr(2, 6);
    const folder = {
      id,
      name: name || '新文件夹',
      noteIds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this.folders.push(folder);
    this.addNotesToFolder(id, noteIds);
    return folder;
  }

  /** 将笔记加入文件夹（幂等），并同步 note.folderId */
  addNotesToFolder(folderId, noteIds = []) {
    const folder = this.getFolderById(folderId);
    if (!folder) return null;
    noteIds.forEach(nid => {
      if (!folder.noteIds.includes(nid)) folder.noteIds.push(nid);
      const note = this.getNoteById(nid);
      if (note) note.folderId = folderId;
    });
    folder.updatedAt = new Date().toISOString();
    this.saveFolders();
    this.saveNotes();
    return folder;
  }

  /** 从文件夹移除单条笔记（保留笔记本体，仅回到顶层列表） */
  removeNoteFromFolder(folderId, noteId) {
    const folder = this.getFolderById(folderId);
    if (!folder) return null;
    folder.noteIds = folder.noteIds.filter(id => id !== noteId);
    const note = this.getNoteById(noteId);
    if (note) note.folderId = null;
    folder.updatedAt = new Date().toISOString();
    this.saveFolders();
    this.saveNotes();
    // 空文件夹自动删除
    if (folder.noteIds.length === 0) {
      this.folders = this.folders.filter(f => f.id !== folderId);
      this.saveFolders();
    }
    return folder;
  }

  renameFolder(folderId, name) {
    const folder = this.getFolderById(folderId);
    if (!folder) return null;
    folder.name = name || folder.name;
    folder.updatedAt = new Date().toISOString();
    this.saveFolders();
    return folder;
  }

  /** 删除文件夹：保留全部笔记（清除其 folderId） */
  deleteFolder(folderId) {
    const folder = this.getFolderById(folderId);
    if (!folder) return false;
    folder.noteIds.forEach(nid => {
      const note = this.getNoteById(nid);
      if (note) note.folderId = null;
    });
    this.folders = this.folders.filter(f => f.id !== folderId);
    this.saveFolders();
    this.saveNotes();
    return true;
  }

  getStats() {
    const stats = {
      total: this.notes.length,
      byCategory: {},
      analyzedCount: this.notes.filter(n => n.analyzed).length
    };
    
    this.notes.forEach(note => {
      const cat = note.category || 'general';
      stats.byCategory[cat] = (stats.byCategory[cat] || 0) + 1;
    });
    
    return stats;
  }
}

module.exports = { Notebook };
