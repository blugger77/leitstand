// Hilfe zum Netzplan: liest HILFE.md bzw. HILFE.en.md (eine Quelle für Popup und GitHub) und zeigt sie kapitelweise an.
// Unterstützt das Markdown, das die Anleitung braucht: Überschriften, Absätze, Listen, Tabellen, **fett**, `code`.

import { t, lang } from './i18n.js';

const cache = {};

// HILFE.md (Deutsch) bzw. HILFE.en.md (Englisch)
async function loadText() {
  const l = lang();
  if (!cache[l]) {
    const res = await fetch(new URL(l === 'en' ? './HILFE.en.md' : './HILFE.md', import.meta.url), { cache: 'no-cache' });
    if (!res.ok) throw new Error(t('Anleitung konnte nicht geladen werden'));
    cache[l] = await res.text();
  }
  return cache[l];
}

function inline(h, text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map(part => {
    if (part.startsWith('**')) return h('strong', {}, part.slice(2, -2));
    if (part.startsWith('`')) return h('code', {}, part.slice(1, -1));
    return part;
  });
}

const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());

// Markdown eines Kapitels in Elemente umsetzen (auch Codeblöcke mit ```)
export function blocks(h, lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.trim().startsWith('```')) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) code.push(lines[i++]);
      i++;
      // Skizzen mit Linienzeichen nicht umbrechen (sonst zerfällt das Bild) – waagrecht scrollen
      out.push(h('pre', { class: /[─│├└┬]/.test(code.join('')) ? 'help-code sketch' : 'help-code' }, h('code', {}, code.join('\n'))));
      continue;
    }
    if (line.startsWith('### ')) { out.push(h('h4', {}, inline(h, line.slice(4)))); i++; continue; }
    if (line.trim().startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++]);
      const [head, , ...body] = rows;
      out.push(h('table', { class: 'help-table' },
        h('thead', {}, h('tr', {}, cells(head).map(c => h('th', {}, inline(h, c))))),
        h('tbody', {}, body.map(r => h('tr', {}, cells(r).map(c => h('td', {}, inline(h, c))))))));
      continue;
    }
    const ordered = /^\d+\.\s/.test(line);
    if (ordered || /^-\s/.test(line)) {
      const items = [];
      while (i < lines.length && (ordered ? /^\d+\.\s/ : /^-\s/).test(lines[i])) {
        let text = lines[i++].replace(/^(\d+\.|-)\s+/, '');
        while (i < lines.length && /^\s{2,}\S/.test(lines[i])) text += ` ${lines[i++].trim()}`;
        items.push(h('li', {}, inline(h, text)));
      }
      out.push(h(ordered ? 'ol' : 'ul', ordered ? { start: Number(/^(\d+)/.exec(line)[1]) } : {}, items));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(###\s|\||-\s|\d+\.\s|```)/.test(lines[i].trim())) para.push(lines[i++].trim());
    out.push(h('p', {}, inline(h, para.join(' '))));
  }
  return out;
}

// Kapitel = Abschnitte ab „## “; was davor steht, ist die Einleitung
export function chapters(text) {
  const list = [];
  let cur = { title: '', lines: [] };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('# ')) continue;
    if (line.startsWith('## ')) { list.push(cur); cur = { title: line.slice(3).trim(), lines: [] }; } else cur.lines.push(line);
  }
  list.push(cur);
  const [intro, ...rest] = list;
  return { intro: intro.lines, chapters: rest };
}

export async function openHelp({ h, openModal, toast }, chapterTitle = '') {
  let doc;
  try {
    doc = chapters(await loadText());
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  const nav = h('nav', { class: 'help-nav' });
  const content = h('div', { class: 'help-content' });
  let current = doc.chapters.find(c => c.title === chapterTitle) || doc.chapters[0];
  const show = ch => {
    current = ch;
    nav.replaceChildren(...doc.chapters.map(c => h('button', { class: `help-link${c === current ? ' on' : ''}`, onclick: () => show(c) }, c.title)));
    content.replaceChildren(...[
      ch === doc.chapters[0] ? h('div', { class: 'help-intro' }, blocks(h, doc.intro)) : null,
      h('h3', {}, ch.title),
      ...blocks(h, ch.lines)].filter(Boolean));
    content.scrollTop = 0;
  };
  show(current);
  openModal({ title: t('Netzplan – Anleitung'), wide: 'xl', body: h('div', { class: 'help-layout' }, nav, content) });
}
