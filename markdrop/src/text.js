
/** Approximate token count: ~4 characters per token for most text, ~1 per CJK character.
 * This is a heuristic, not a model-specific tokenizer. */
export function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0, other = 0;
  for (const ch of text) {
    if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/u.test(ch)) cjk++;
    else other += ch.length;
  }
  return Math.ceil(cjk + other / 4);
}

export function countWords(text) {
  return text.trim() ? (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length : 0;
}

function segments(md) {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let fence = null;
  for (const line of lines) {
    const m = line.match(/^\s{0,20}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      out.push({ line, code: true });
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null;
    } else if (m) {
      fence = m[1];
      out.push({ line, code: true });
    } else out.push({ line, code: false });
  }
  return out;
}

function outsideInlineCode(line, fn) {
  return line.split(/(`+[^`]*`+)/g).map((part, i) => i % 2 ? part : fn(part)).join("");
}

export function cleanupMarkdown(input, options = {}) {
  const normalized = String(input).replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  let lines = segments(normalized);
  for (const item of lines) {
    if (item.code) continue;
    item.line = outsideInlineCode(item.line, (s) => {
      let t = s;
      if (options.removeImages) {
        t = t.replace(/!\[(?:\\.|[^\]\\])*\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "");
        t = t.replace(/!\[(?:\\.|[^\]\\])*\]\[[^\]]*\]/g, "");
        t = t.replace(/<img\b[^>]*>/gi, "");
      }
      if (options.fixHyphens) t = t.replace(/\u00AD/g, "");
      if (options.collapseWhitespace) {
        const indent = t.match(/^[ \t]*/)?.[0] || "";
        t = indent + t.slice(indent.length).replace(/[^\S\n]{2,}/g, " ").replace(/\u00A0/g, " ");
      }
      return t;
    });
    if (options.collapseWhitespace) item.line = item.line.replace(/[ \t\u00A0]+$/g, "");
  }

  if (options.fixHyphens) {
    const joined = [];
    for (let i = 0; i < lines.length; i++) {
      const cur = lines[i], next = lines[i + 1];
      if (next && !cur.code && !next.code && /[\p{L}]-$/u.test(cur.line) && /^\p{Ll}/u.test(next.line) && !/^\s*\|/.test(cur.line)) {
        lines[i + 1] = { ...next, line: cur.line.slice(0, -1) + next.line };
      } else joined.push(cur);
    }
    lines = joined;
  }

  if (options.collapseWhitespace) {
    const out = [];
    for (const item of lines) {
      if (!item.code && !item.line.trim()) {
        if (!out.length || (!out[out.length - 1].code && !out[out.length - 1].line.trim())) continue;
      }
      out.push(item);
    }
    while (out.length && !out[out.length - 1].code && !out[out.length - 1].line.trim()) out.pop();
    lines = out;
    return lines.map((l) => l.line).join("\n");
  }
  return lines.map((l) => l.line).join("\n");
}

function splitBlocks(text, preservePageMarkers = false) {
  const lines = segments(text);
  const blocks = [];
  let current = [];
  const flush = () => {
    if (current.length) {
      const t = current.join("\n");
      if (t.trim()) blocks.push(t.trimEnd());
      current = [];
    }
  };
  for (const { line, code } of lines) {
    if (!code && /^<!-- Page \d+ -->$/.test(line.trim()) && !preservePageMarkers) continue;
    if (!code && !line.trim()) { flush(); continue; }
    if (!code && /^#{1,6}\s+\S/.test(line)) {
      flush();
      blocks.push(line);
      continue;
    }
    if (!code && /^\s{0,3}(?:[-*+]|\d+[.)])\s+/.test(line) && current.length && !current[current.length - 1].startsWith("|")) {
      // Keep indented child items with their parent where possible.
      if (!/^\s/.test(line)) flush();
    }
    current.push(line);
  }
  flush();
  return blocks;
}

function atoms(text, limit) {
  if (estimateTokens(text) <= limit) return [text];
  const out = [];
  // Prefer sentence and line boundaries.
  const sentences = text.match(/[\s\S]*?(?:[.!?。！？](?:\s+|$)|\n+|$)/gu)?.filter(Boolean) || [text];
  let buffer = "";
  const push = () => { if (buffer.trim()) out.push(buffer.trim()); buffer = ""; };
  for (const sentence of sentences) {
    if (estimateTokens(sentence.trim()) > limit) {
      push();
      const words = sentence.match(/\S+\s*/gu) || [];
      for (const word of words) {
        if (estimateTokens(word.trim()) > limit) {
          push();
          let piece = "";
          for (const ch of word.trim()) {
            if (piece && estimateTokens(piece + ch) > limit) { out.push(piece); piece = ""; }
            piece += ch;
          }
          if (piece) buffer = piece;
        } else if (buffer && estimateTokens((buffer + word).trim()) > limit) {
          push(); buffer = word;
        } else buffer += word;
      }
      push();
    } else if (buffer && estimateTokens((buffer + sentence).trim()) > limit) {
      push(); buffer = sentence;
    } else buffer += sentence;
  }
  push();
  return out;
}

function suffix(text, overlap) {
  if (overlap <= 0 || !text) return "";
  if (estimateTokens(text) <= overlap) return text;
  const words = text.match(/\S+/gu) || [];
  let result = "";
  for (let i = words.length - 1; i >= 0; i--) {
    const candidate = words[i] + (result ? " " + result : "");
    if (estimateTokens(candidate) > overlap) break;
    result = candidate;
  }
  if (!result) {
    const chars = [...text];
    for (let i = chars.length - 1; i >= 0; i--) {
      if (estimateTokens(chars[i] + result) > overlap) break;
      result = chars[i] + result;
    }
  }
  return result;
}

export function validateChunkOptions(size, overlap) {
  if (!Number.isInteger(size) || size < 32 || size > 10000) throw new Error("Chunk size must be a whole number between 32 and 10,000 estimated tokens.");
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= size) throw new Error("Overlap must be a whole number from 0 to less than the chunk size.");
}

export function chunkDocument(doc, options = {}) {
  const size = options.size ?? 500;
  const overlap = options.overlap ?? 50;
  const splitHeadings = options.splitHeadings ?? true;
  validateChunkOptions(size, overlap);

  const sections = doc.sections || [{ text: doc.markdown || "", meta: {} }];
  const chunks = [];
  let headings = [];
  let current = [];

  const join = (parts) => parts.map((p, i) => i === 0 ? p.text : (p.separator ?? "\n\n") + p.text).join("");

  function emit() {
    if (!current.length || current.every((p) => p.overlap)) return;
    const text = join(current).trim();
    if (!text) return;
    const locations = [];
    for (const p of current) {
      const key = JSON.stringify(p.meta);
      if (!locations.some((l) => JSON.stringify(l) === key)) locations.push({ ...p.meta });
    }
    const index = chunks.length;
    const chunk = {
      id: doc.name + "#" + (index + 1),
      source: doc.name,
      format: doc.format || "",
      index,
      ...locations[0],
      heading: current.find((p) => !p.overlap)?.heading || current[0].heading || null,
      token_estimate: estimateTokens(text),
      text,
    };
    const pages = locations.flatMap((l) => l.page ? [l.page, l.page_end || l.page] : []);
    if (pages.length && Math.max(...pages) !== pages[0]) chunk.page_end = Math.max(...pages);
    if (locations.length > 1) chunk.locations = locations;
    chunks.push(chunk);
  }

  function takePrefix(text, limit) {
    if (limit <= 0) return null;
    let index = 0, tokenWeight = 0, boundary = -1;
    for (const t of text.matchAll(/\S+\s*/gu)) {
      const core = t[0].trimEnd();
      const end = t.index + core.length;
      for (const ch of text.slice(index, end)) {
        tokenWeight += /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/u.test(ch) ? 1 : ch.length / 4;
      }
      index = end;
      if (Math.ceil(tokenWeight) > limit) {
        if (boundary < 0) {
          let prefix = "";
          for (const ch of core) {
            if (estimateTokens(prefix + ch) > limit) break;
            prefix += ch;
          }
          return prefix ? { prefix, rest: text.slice(prefix.length), separator: "" } : null;
        }
        const after = text.slice(boundary);
        const rest = after.trimStart();
        return { prefix: text.slice(0, boundary), rest, separator: after.slice(0, after.length - rest.length) };
      }
      boundary = end;
    }
    return null;
  }

  function add(part) {
    if (current.length && estimateTokens(join([...current, part])) > size) {
      const previousText = join(current);
      const sep = part.separator ?? "\n\n";
      const onlyHeadings = current.every((p) => p.isHeading);

      if (onlyHeadings) {
        const split = takePrefix(part.text, size - estimateTokens(previousText + sep) - 1);
        if (split?.rest) {
          current.push({ ...part, text: split.prefix });
          add({ ...part, text: split.rest, separator: split.separator });
          return;
        }
      } else if (overlap > 0) {
        const tail = suffix(previousText, overlap);
        const room = size - estimateTokens(tail) - Math.max(1, estimateTokens(sep)) - 1;
        if (estimateTokens(tail + sep + part.text) > size && room >= Math.max(2, Math.floor((size - overlap) / 3))) {
          const split = takePrefix(part.text, Math.max(1, room));
          if (split?.rest) {
            addChunkPart({ ...part, text: split.prefix }, true);
            add({ ...part, text: split.rest, separator: split.separator });
            return;
          }
        }
      }
    }
    addChunkPart(part, false);
  }

  function addChunkPart(part, forceNew) {
    if (current.length && (forceNew || estimateTokens(join([...current, part])) > size)) {
      const previous = join(current);
      emit();
      const previousParts = current;
      current = [];
      if (overlap > 0) {
        // Leave room for the new content; overlap must never force the limit.
        let available = overlap;
        const take = Math.min(available, size - estimateTokens(part.text) - 2);
        if (take > 0) {
          let tail = suffix(previous, take);
          while (tail && estimateTokens(tail + "\n\n" + part.text) > size) tail = suffix(tail, estimateTokens(tail) - 1);
          if (tail) {
            // Preserve metadata of overlapping content.
            const overlapLocations = [];
            let accumulated = 0;
            for (let i = previousParts.length - 1; i >= 0; i--) {
              overlapLocations.unshift(previousParts[i]);
              accumulated += estimateTokens(previousParts[i].text);
              if (accumulated >= estimateTokens(tail)) break;
            }
            if (overlapLocations.length === 1) current.push({ ...overlapLocations[0], text: tail, overlap: true });
            else {
              // Use the starting location's metadata and retain additional locations.
              current.push({ ...overlapLocations[0], text: tail, overlap: true, extra: overlapLocations.slice(1).map((p) => p.meta) });
            }
          }
        }
      }
    }
    current.push(part);
  }

  for (const section of sections) {
    for (const block of splitBlocks(section.text, false)) {
      const hm = block.match(/^(#{1,6})\s+(.+)$/);
      if (hm) {
        const level = hm[1].length;
        headings = headings.filter((h) => h.level < level);
        headings.push({ level, text: hm[2].replace(/\\([\\`*_[\]<])/g, "$1").trim() });
        if (splitHeadings) {
          // Keep consecutive parent/child headings together with the following content.
          const onlyHeadings = current.every((p) => p.isHeading);
          if (!(onlyHeadings && current.length)) {
            emit();
            current = [];
          }
        }
      }
      const heading = headings.map((h) => h.text).join(" > ") || null;

      // Repeat table headers when a large Markdown table spans chunks.
      const lines = block.split("\n");
      const isTable = lines.length > 2 && lines[0].startsWith("|") && /^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(lines[1]);
      if (isTable && estimateTokens(block) > size) {
        const header = lines[0] + "\n" + lines[1];
        if (estimateTokens(header) < size / 2) {
          let group = header;
          for (const row of lines.slice(2)) {
            if (estimateTokens(group + "\n" + row) > size && group !== header) {
              add({ text: group, meta: section.meta || {}, heading });
              group = header;
            }
            if (estimateTokens(header + "\n" + row) > size) {
              if (group !== header) add({ text: group, meta: section.meta || {}, heading });
              for (const a of atoms(row, size)) add({ text: a, meta: section.meta || {}, heading });
              group = header;
            } else group += "\n" + row;
          }
          if (group !== header) add({ text: group, meta: section.meta || {}, heading });
          continue;
        }
      }

      const pieces = atoms(block, size);
      pieces.forEach((p, i) => add({
        text: p, meta: section.meta || {}, heading,
        separator: i > 0 ? " " : "\n\n",
        isHeading: !!hm,
      }));
    }
  }
  emit();

  // Include metadata retained for overlaps spanning multiple locations.
  return chunks;
}

export function toJSONL(chunks) {
  return chunks.map((c) => JSON.stringify(c)).join("\n") + (chunks.length ? "\n" : "");
}
