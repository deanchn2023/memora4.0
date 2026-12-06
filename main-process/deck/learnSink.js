'use strict';

/**
 * 模板解析学习方向落点：故事线 → 需求管理片段；知识 → 记事本笔记。
 * 依赖注入 snippets / notebook，避免子模块 require 装配层。
 */

const path = require('path');
const { createSnippets } = require('./snippets');

const MAX_TEXT = 6000;

function cleanList(value, max, len) {
  return (Array.isArray(value) ? value : [])
    .map((v) => String(v || '').trim().slice(0, len))
    .filter(Boolean)
    .slice(0, max);
}

function storylineText(data, templateName) {
  if (!data || typeof data !== 'object') return '';
  const lines = [`【模板故事线】${String(data.title || templateName || '模板').slice(0, 80)}`];
  if (data.structure) lines.push(`叙事结构：${String(data.structure).slice(0, 120)}`);
  if (data.rhythm) lines.push(`章节节奏：${String(data.rhythm).slice(0, 200)}`);
  const sections = Array.isArray(data.sections) ? data.sections.slice(0, 12) : [];
  if (sections.length) {
    lines.push('章节安排：');
    sections.forEach((s, i) => {
      const name = String((s && s.name) || '').trim().slice(0, 60);
      if (!name) return;
      const purpose = String((s && s.purpose) || '').trim().slice(0, 120);
      const key = String((s && s.keyMessage) || '').trim().slice(0, 140);
      const rawRange = s && s.pageRange;
      const range = Array.isArray(rawRange)
        ? (String(rawRange[0] || '') === String(rawRange[1] || '')
          ? String(rawRange[0] || '')
          : `${rawRange[0] || ''}–${rawRange[1] || ''}`)
        : String(rawRange || '').trim().slice(0, 20);
      lines.push(`${i + 1}. ${name}${range ? `（第 ${range} 页）` : ''}${purpose ? `：${purpose}` : ''}${key ? `；核心信息：${key}` : ''}`);
    });
  }
  const outline = cleanList(data.sampleOutline, 30, 80);
  if (outline.length) lines.push(`示例大纲：${outline.join(' → ')}`);
  return lines.join('\n').slice(0, MAX_TEXT);
}

function knowledgeText(data, templateName) {
  if (!data || typeof data !== 'object') return '';
  const lines = [`【模板知识】${String(data.title || templateName || '模板').slice(0, 80)}`];
  if (data.summary) lines.push(`摘要：${String(data.summary).slice(0, 400)}`);
  const points = cleanList(data.keyPoints, 20, 200);
  if (points.length) lines.push(`关键要点：\n${points.map((p) => `- ${p}`).join('\n')}`);
  const facts = (Array.isArray(data.facts) ? data.facts : []).slice(0, 20);
  if (facts.length) {
    lines.push('事实与数据：');
    facts.forEach((f) => {
      const claim = String((f && f.claim) || '').trim().slice(0, 200);
      if (!claim) return;
      const evidence = String((f && f.evidence) || '').trim().slice(0, 80);
      lines.push(`- ${claim}${evidence ? `（来源：${evidence}）` : ''}`);
    });
  }
  const glossary = (Array.isArray(data.glossary) ? data.glossary : []).slice(0, 20);
  if (glossary.length) {
    lines.push('术语表：');
    glossary.forEach((g) => {
      const term = String((g && g.term) || '').trim().slice(0, 60);
      const meaning = String((g && g.meaning) || '').trim().slice(0, 200);
      if (term) lines.push(`- ${term}：${meaning}`);
    });
  }
  return lines.join('\n').slice(0, MAX_TEXT);
}

function countHash(notebook, content) {
  try {
    if (notebook && typeof notebook._hashContent === 'function') return notebook._hashContent(content);
  } catch (_) { /* ignore */ }
  return null;
}

/**
 * 在拆解入库后应用学习方向产物。
 * 返回 { entry, results }：entry 带 storylineSnippetId / knowledgeNoteId。
 */
function apply({ store, job, entry, getNotebook, getUserData }) {
  const outDir = path.join(job.workDir || '', 'template');
  const targets = Array.isArray(job.learnTargets) ? job.learnTargets : ['layout'];
  const results = { layout: 'ok' };
  const next = { ...entry };

  if (targets.includes('storyline')) {
    const data = store.readJson(path.join(outDir, 'storyline.json'), null);
    const text = storylineText(data, entry.name);
    if (!text) {
      results.storyline = 'missing';
    } else {
      try {
        const snippets = createSnippets({ getUserData });
        const r = snippets.save({
          id: `tpl_story_${entry.id}`,
          name: `${entry.name || '模板'} · 故事线`,
          text
        });
        if (r && r.ok) {
          results.storyline = 'ok';
          next.storylineSnippetId = `tpl_story_${entry.id}`;
        } else {
          results.storyline = (r && r.error) || 'failed';
        }
      } catch (e) {
        results.storyline = 'failed';
      }
    }
  }

  if (targets.includes('knowledge')) {
    const data = store.readJson(path.join(outDir, 'knowledge.json'), null);
    const text = knowledgeText(data, entry.name);
    const notebook = getNotebook && getNotebook();
    if (!text) {
      results.knowledge = 'missing';
    } else if (!notebook) {
      results.knowledge = 'unavailable';
    } else {
      try {
        const title = `${entry.name || '模板'} · 模板知识`;
        const prevId = entry.knowledgeNoteId || '';
        const prev = prevId && notebook.getNoteById ? notebook.getNoteById(prevId) : null;
        const tags = ['DeckCraft', '模板知识', String(entry.name || '').slice(0, 40)].filter(Boolean);
        if (prev) {
          notebook.updateNote(prevId, {
            title,
            content: text,
            htmlContent: null,
            tags,
            contentHash: countHash(notebook, text) || prev.contentHash
          });
          results.knowledge = 'ok';
          next.knowledgeNoteId = prevId;
        } else {
          const note = notebook.addNote({ title, content: text, tags, category: 'general' });
          if (note && note.id) {
            results.knowledge = 'ok';
            next.knowledgeNoteId = note.id;
          } else {
            results.knowledge = 'duplicate';
          }
        }
      } catch (e) {
        results.knowledge = 'failed';
      }
    }
  }

  return { entry: next, results };
}

module.exports = { apply, storylineText, knowledgeText };
