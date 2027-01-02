
import { safeURL } from "./util.js";

// Preview renderer: constructs DOM nodes only; never inserts document HTML.
export function renderMarkdown(markdown, container) {
  const doc = container.ownerDocument;
  const el = (name, cls) => {
    const n = doc.createElement(name);
    if (cls) n.className = cls;
    return n;
  };

  function inline(text, parent) {
    const re = /\\([\\`*_[\]{}()#+\-.!|<>~])|(`+)([\s\S]*?)\2|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<br\s*\/?>|<https?:\/\/[^>]+>|\*\*\*([\s\S]+?)\*\*\*|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|(?<![\w*])\*([^*\n]+?)\*(?!\*)|(?<!\w)_([^_\n]+?)_(?!\w)/g;
    let last = 0, m;
    const entities = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const appendText = (s) => { if (s) parent.appendChild(doc.createTextNode(entities(s))); };
    while ((m = re.exec(text))) {
      appendText(text.slice(last, m.index));
      last = re.lastIndex;
      if (m[1] !== undefined) parent.appendChild(doc.createTextNode(m[1]));
      else if (m[2]) {
        const c = el("code"); c.textContent = m[3]; parent.appendChild(c);
      } else if (m[5] !== undefined) {
        const url = safeURL(m[5], { image: true });
        if (url.startsWith("data:image/")) {
          const img = el("img"); img.src = url; img.alt = m[4]; parent.appendChild(img);
        } else {
          const span = el("span", "image-placeholder");
          span.textContent = "▧ " + (m[4] || "Image");
          span.title = url ? url + " (external images are not loaded)" : "Embedded image";
          parent.appendChild(span);
        }
      } else if (m[7] !== undefined) {
        const url = safeURL(m[7]);
        if (/^(https?:|mailto:|tel:)/i.test(url)) {
          const a = el("a"); a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
          inline(m[6], a); parent.appendChild(a);
        } else {
          const span = el("span", "local-link"); span.title = url;
          inline(m[6], span); parent.appendChild(span);
        }
      } else if (/^<br/i.test(m[0])) parent.appendChild(el("br"));
      else if (m[0].startsWith("<http")) {
        const a = el("a"); a.href = m[0].slice(1, -1); a.textContent = a.href;
        a.target = "_blank"; a.rel = "noopener noreferrer"; parent.appendChild(a);
      } else {
        const isStrong = m[8] !== undefined || m[9] !== undefined || m[10] !== undefined;
        const node = el(m[11] !== undefined ? "del" : isStrong ? "strong" : "em");
        const content = m[8] ?? m[9] ?? m[10] ?? m[11] ?? m[12] ?? m[13] ?? "";
        if (m[8] !== undefined) { const em = el("em"); inline(content, em); node.appendChild(em); }
        else inline(content, node);
        parent.appendChild(node);
      }
    }
    appendText(text.slice(last));
    return parent;
  }

  const splitRow = (line) => {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells = [];
    let cur = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; }
      else if (s[i] === "|") { cells.push(cur.trim()); cur = ""; }
      else cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  };
  const isSeparator = (s) => !!s && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(s) && s.includes("-") && s.includes("|");
  const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const fenceRe = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;

  function blocks(lines, parent, depth = 0) {
    if (depth > 30) { parent.appendChild(doc.createTextNode(lines.join("\n"))); return; }
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = line.match(fenceRe))) {
        const f = m[1];
        const code = [];
        i++;
        while (i < lines.length) {
          const close = lines[i].trim();
          if (close.startsWith(f) && [...close].every((c) => c === f[0])) { i++; break; }
          code.push(lines[i++]);
        }
        const pre = el("pre"), c = el("code");
        c.textContent = code.join("\n");
        pre.appendChild(c); parent.appendChild(pre);
        continue;
      }
      if ((m = line.match(/^\s*<!-- Page (\d+) -->\s*$/))) {
        const marker = el("div", "page-marker");
        const label = el("span"); label.textContent = "Page " + m[1];
        marker.appendChild(label); parent.appendChild(marker); i++; continue;
      }
      if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
        parent.appendChild(inline(m[2], el("h" + m[1].length))); i++; continue;
      }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { parent.appendChild(el("hr")); i++; continue; }
      if (line.includes("|") && isSeparator(lines[i + 1])) {
        const wrapper = el("div", "table-scroll");
        wrapper.tabIndex = 0;
        wrapper.setAttribute("role", "region");
        wrapper.setAttribute("aria-label", "Table");
        const t = el("table"), head = el("thead"), body = el("tbody"), tr = el("tr");
        const aligns = splitRow(lines[i + 1]).map((c) => c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : "");
        const addRow = (cells, target, row, kind) => {
          cells.forEach((c, j) => {
            const cell = inline(c, el(kind));
            if (aligns[j]) cell.classList.add("align-" + aligns[j]);
            row.appendChild(cell);
          });
          target.appendChild(row);
        };
        addRow(splitRow(line), head, tr, "th");
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) addRow(splitRow(lines[i++]), body, el("tr"), "td");
        t.append(head, body); wrapper.appendChild(t); parent.appendChild(wrapper);
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*> ?/, ""));
        const q = el("blockquote"); blocks(quote, q, depth + 1); parent.appendChild(q); continue;
      }
      if ((m = line.match(listRe))) {
        const base = m[1].replace(/\t/g, "    ").length;
        const ordered = /^\d/.test(m[2]);
        const list = el(ordered ? "ol" : "ul");
        if (ordered) list.start = parseInt(m[2], 10) || 1;
        while (i < lines.length) {
          const item = lines[i].match(listRe);
          if (!item) break;
          const indent = item[1].replace(/\t/g, "    ").length;
          if (indent !== base && !(indent > base && false)) {
            if (indent < base) break;
          }
          if (indent > base + 1) break;
          if (/^\d/.test(item[2]) !== ordered) break;
          const contentIndent = item[1].length + item[2].length + 1;
          const inner = [item[3]];
          i++;
          while (i < lines.length) {
            if (!lines[i].trim()) {
              let j = i + 1;
              while (j < lines.length && !lines[j].trim()) j++;
              if (j < lines.length && lines[j].match(/^\s*/)[0].length > base) {
                inner.push(""); i++; continue;
              }
              break;
            }
            const ind = lines[i].match(/^\s*/)[0].replace(/\t/g, "    ").length;
            if (ind <= base) break;
            const strip = Math.min(contentIndent, ind);
            inner.push(lines[i].slice(strip));
            i++;
          }
          const li = el("li");
          const task = inner[0].match(/^\[([ xX])\]\s+(.*)$/);
          if (task) {
            const cb = el("input"); cb.type = "checkbox"; cb.checked = task[1] !== " "; cb.disabled = true;
            li.appendChild(cb); li.appendChild(doc.createTextNode(" "));
            inner[0] = task[2];
          }
          blocks(inner, li, depth + 1);
          if (li.firstChild?.tagName === "P") li.firstChild.classList.add("tight");
          list.appendChild(li);
          // Lists may contain blank lines between sibling items.
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j > i && j < lines.length) {
            const next = lines[j].match(listRe);
            if (next && next[1].length === base && /^\d/.test(next[2]) === ordered) i = j;
          }
        }
        parent.appendChild(list);
        continue;
      }

      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim()) {
        const l = lines[i];
        if (fenceRe.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || listRe.test(l) ||
            /^\s*<!-- Page \d+ -->\s*$/.test(l) || /^\s*(?:-{3,}|\*{3,})\s*$/.test(l) ||
            (l.includes("|") && isSeparator(lines[i + 1]))) break;
        para.push(l); i++;
      }
      const p = el("p");
      para.forEach((l, j) => {
        inline(j < para.length - 1 ? l.trimEnd() : l, p);
        if (j < para.length - 1) {
          if (/ {2}$/.test(l) || l.endsWith("\\")) p.appendChild(el("br"));
          else p.appendChild(doc.createTextNode("\n"));
        }
      });
      parent.appendChild(p);
    }
  }

  const limit = 200000;
  let source = markdown;
  let truncated = false;
  if (source.length > limit) {
    const cut = source.lastIndexOf("\n", limit);
    source = source.slice(0, cut > 0 ? cut : limit);
    truncated = true;
  }
  const fragment = doc.createDocumentFragment();
  // Use a temporary element so block parsing can append children.
  const temp = el("div");
  blocks(source.replace(/\r\n?/g, "\n").split("\n"), temp);
  while (temp.firstChild) fragment.appendChild(temp.firstChild);
  if (truncated) {
    const note = el("p", "preview-note");
    note.textContent = "Preview shortened for performance. Copying and downloading include the complete document.";
    fragment.appendChild(note);
  }
  container.replaceChildren(fragment);
}
