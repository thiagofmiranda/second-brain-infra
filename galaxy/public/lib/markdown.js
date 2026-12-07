// A small Markdown reader for the note panel. It returns plain data (blocks and inline
// tokens), never HTML: the page builds DOM nodes with textContent, so note text can't
// inject markup or scripts. Covers what vault notes use: headings, paragraphs, lists,
// quotes, code, rules, [[wikilinks]], [links](https://…), **bold**, *italic* and `code`.

/** Drops a leading YAML frontmatter block. */
export function stripFrontmatter(text) {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return m ? text.slice(m[0].length) : text;
}

const INLINE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\s][^*]*)\*/g;

export function inline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ t: "text", v: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: "wiki", target: m[1].trim(), v: (m[2] ?? m[1]).trim() });
    else if (m[3] !== undefined) {
      // Only web links become links; anything else (javascript:, data:, relative) stays text.
      out.push(/^https?:\/\//i.test(m[4]) ? { t: "link", href: m[4], v: m[3] } : { t: "text", v: m[3] });
    } else if (m[5] !== undefined) out.push({ t: "strong", v: m[5] });
    else if (m[6] !== undefined) out.push({ t: "code", v: m[6] });
    else out.push({ t: "em", v: m[7] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out;
}

export function parseNote(text) {
  const lines = stripFrontmatter(text).split(/\r?\n/);
  const blocks = [];
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ t: "p", inline: inline(para.join(" ")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^\s*```/.test(line)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      blocks.push({ t: "code", v: code.join("\n") });
    } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flush();
      blocks.push({ t: "h", level: m[1].length, inline: inline(m[2].trim()) });
    } else if ((m = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/))) {
      flush();
      const box = m[2] === undefined ? null : m[2].trim() !== "";
      blocks.push({ t: "li", ordered: m[1] !== undefined, checked: box, depth: Math.floor((line.match(/^\s*/)[0].length) / 2), inline: inline(m[3]) });
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flush();
      blocks.push({ t: "quote", inline: inline(m[1]) });
    } else if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flush();
      blocks.push({ t: "hr" });
    } else if (!line.trim()) flush();
    else para.push(line.trim());
  }
  flush();
  return blocks;
}
