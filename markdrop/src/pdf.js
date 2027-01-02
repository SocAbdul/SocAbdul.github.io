
import { unzipSync } from "../vendor/fflate.js";
import { blocksToMarkdown, fence as fenceCode } from "./util.js";

let pdfPromise;
let cmapPromise;
const isNode = typeof window === "undefined" && typeof process !== "undefined" && !!process.versions?.node;

async function loadPDFJS() {
  if (!pdfPromise) {
    pdfPromise = (async () => {
      const original = console.log;
      if (isNode) {
        console.log = (...args) => {
          const s = String(args[0] || "");
          if (s.startsWith('Warning: Cannot load "@napi-rs/canvas"') || s.startsWith("Warning: Cannot polyfill")) return;
          original(...args);
        };
      }
      try {
        const lib = await import("../vendor/pdfjs/pdf.min.mjs");
        lib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
        return lib;
      } finally {
        if (isNode) console.log = original;
      }
    })().catch((e) => { pdfPromise = null; throw e; });
  }
  return pdfPromise;
}

async function loadCMaps() {
  if (!cmapPromise) {
    const url = new URL("../vendor/pdfjs/cmaps.zip", import.meta.url);
    cmapPromise = (async () => {
      let data;
      if (isNode) {
        const fs = await import("node:fs/promises");
        data = new Uint8Array(await fs.readFile(url));
      } else {
        const r = await fetch(url);
        if (!r.ok) throw new Error("Could not load PDF character maps.");
        data = new Uint8Array(await r.arrayBuffer());
      }
      return unzipSync(data);
    })().catch((e) => { cmapPromise = null; throw e; });
  }
  return cmapPromise;
}

class PackedCMapFactory {
  async fetch({ name }) {
    const maps = await loadCMaps();
    const data = maps[name + ".bcmap"];
    if (!data) throw new Error("Unknown PDF character map: " + name);
    return { cMapData: data, isCompressed: true };
  }
}

export async function parsePDF(bytes, onProgress = () => {}) {
  const lib = await loadPDFJS();
  const task = lib.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useWorkerFetch: false,
    CMapReaderFactory: PackedCMapFactory,
    cMapUrl: new URL("../vendor/pdfjs/", import.meta.url).href,
    cMapPacked: true,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      onProgress(i, doc.numPages);
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      let annotations = [];
      try { annotations = await page.getAnnotations({ intent: "display" }); } catch { /* links are optional */ }
      const links = annotations.filter((a) => a.subtype === "Link" && a.url).map((a) => {
        const p1 = viewport.convertToViewportPoint(a.rect[0], a.rect[1]);
        const p2 = viewport.convertToViewportPoint(a.rect[2], a.rect[3]);
        return { url: a.url, x1: Math.min(p1[0], p2[0]), x2: Math.max(p1[0], p2[0]), y1: Math.min(p1[1], p2[1]), y2: Math.max(p1[1], p2[1]) };
      });
      const items = [];
      for (const it of content.items) {
        if (typeof it.str !== "string" || !it.str) continue;
        const tx = lib.Util.transform(viewport.transform, it.transform);
        const size = Math.hypot(tx[2], tx[3]) || it.height || Math.hypot(it.transform[0], it.transform[1]) || 10;
        const font = content.styles?.[it.fontName];
        const item = {
          str: it.str.normalize("NFC").replace(/[\uFB00-\uFB04]/g, (c) => ({ "\uFB00":"ff", "\uFB01":"fi", "\uFB02":"fl", "\uFB03":"ffi", "\uFB04":"ffl" })[c]),
          x: tx[4], y: tx[5], width: it.width || 0, size,
          mono: /mono|courier/i.test(font?.fontFamily || ""),
          dir: it.dir,
        };
        const match = links.find((l) => item.x + item.width / 2 >= l.x1 - 1 && item.x + item.width / 2 <= l.x2 + 1 && item.y - size / 3 >= l.y1 - 2 && item.y - size / 3 <= l.y2 + 2);
        if (match) item.url = match.url;
        items.push(item);
      }
      pages.push({ number: i, width: viewport.width, height: viewport.height, lines: orderLines(items, viewport.width, viewport.height) });
      page.cleanup();
    }
    let title = "";
    try { title = (await doc.getMetadata())?.info?.Title || ""; } catch { /* optional metadata */ }
    const empty = pages.filter((p) => !p.lines.length).map((p) => p.number);
    const warnings = [];
    if (empty.length === pages.length) warnings.push("No text layer found. This PDF may be a scanned image; OCR is not included.");
    else if (empty.length) warnings.push("No text found on page" + (empty.length > 1 ? "s " : " ") + empty.join(", ") + ". These pages may be blank or scanned images.");
    return { title: String(title), pdfPages: pages, warnings };
  } catch (e) {
    if (e?.name === "PasswordException") throw new Error("This PDF is password-protected. Remove the password and try again.");
    throw e;
  } finally {
    await task.destroy().catch(() => {});
  }
}

function groupLines(items) {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    let target;
    for (let i = rows.length - 1; i >= 0 && i >= rows.length - 4; i--) {
      const r = rows[i];
      if (Math.abs(r.y - it.y) <= Math.max(2, Math.min(r.size, it.size) * 0.35)) { target = r; break; }
    }
    if (target) {
      target.items.push(it);
      if (it.str.trim() && it.size > target.size && it.str.length >= 3) target.size = it.size;
    } else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  return rows.map((r) => makeLine(r)).filter((l) => l && l.text.trim());
}

function makeLine(r) {
  const items = r.items.sort((a, b) => a.x - b.x);
  const visible = items.filter((i) => i.str.trim());
  if (!visible.length) return null;
  // Preserve extraction order for predominantly right-to-left lines.
  const rtl = visible.filter((i) => i.dir === "rtl").length > visible.length / 2;
  if (rtl) items.reverse();

  let text = "";
  let prev = null;
  const fragments = [];
  for (const it of items) {
    let sep = "";
    if (prev) {
      const gap = rtl ? prev.x - (it.x + it.width) : it.x - (prev.x + prev.width);
      if (gap > Math.max(1, Math.min(prev.size, it.size) * 0.16) && !/\s$/.test(text) && !/^\s/.test(it.str)) sep = " ";
    }
    text += sep + it.str;
    if (sep) fragments.push({ text: sep });
    fragments.push({ text: it.str, url: it.url });
    prev = it;
  }
  const sizes = new Map();
  for (const it of visible) {
    const s = Math.round(it.size * 2) / 2;
    sizes.set(s, (sizes.get(s) || 0) + it.str.trim().length);
  }
  const size = [...sizes].sort((a, b) => b[1] - a[1])[0][0];
  return {
    text: text.replace(/\s+/g, " ").trim(),
    x: Math.min(...visible.map((i) => i.x)),
    end: Math.max(...visible.map((i) => i.x + i.width)),
    y: r.y,
    size,
    mono: visible.every((i) => i.mono),
    fragments: fragments.some((f) => f.url) ? fragments : undefined,
  };
}

function segmentsOf(items) {
  const sorted = [...items].filter((i) => i.str.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    let row = rows.length ? rows[rows.length - 1] : null;
    if (row && Math.abs(row.y - it.y) <= Math.max(2, Math.min(row.size, it.size) * .35)) row.items.push(it);
    else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  const segments = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let seg = null;
    for (const it of row.items) {
      if (seg && it.x - seg.end < Math.max(18, it.size * 1.8)) {
        seg.end = Math.max(seg.end, it.x + it.width);
        seg.len += it.str.length;
      } else {
        seg = { x: it.x, end: it.x + it.width, y: it.y, len: it.str.length };
        segments.push(seg);
      }
    }
  }
  return segments;
}

/** Detect a vertical gutter for common two-column prose layouts. */
function orderLines(items, width, height) {
  const body = items.filter((i) => i.y > height * .08 && i.y < height * .92);
  const segments = segmentsOf(body);
  let best = null;
  for (let f = .35; f <= .651; f += .025) {
    const x = width * f;
    const left = segments.filter((s) => s.end <= x - 4);
    const right = segments.filter((s) => s.x >= x + 4);
    const cross = segments.filter((s) => s.end > x - 4 && s.x < x + 4);
    const proseL = left.filter((s) => s.len >= 25 && s.end - s.x > width * .2);
    const proseR = right.filter((s) => s.len >= 25 && s.end - s.x > width * .2);
    if (proseL.length < 4 || proseR.length < 4) continue;
    if (cross.length > Math.max(3, segments.length * .2)) continue;
    const score = proseL.length + proseR.length - cross.length * 2;
    if (!best || score > best.score) best = { x, score };
  }
  if (!best) return groupLines(items);

  // Full-width lines divide the page into horizontal bands.
  const crossing = segmentsOf(items).filter((s) => s.x < best.x && s.end > best.x);
  const barriers = [...new Set(crossing.map((s) => s.y))].sort((a, b) => a - b);
  const result = [];
  let remaining = [...items];
  const flushBand = (band) => {
    const left = band.filter((i) => i.x + i.width / 2 < best.x);
    const right = band.filter((i) => i.x + i.width / 2 >= best.x);
    const l = groupLines(left), r = groupLines(right);
    if (l.length && r.length) r[0].columnStart = true;
    result.push(...l, ...r);
  };
  for (const y of barriers) {
    const bandItems = remaining.filter((i) => i.y < y - 2);
    flushBand(bandItems);
    const current = remaining.filter((i) => Math.abs(i.y - y) <= 2);
    result.push(...groupLines(current));
    remaining = remaining.filter((i) => i.y > y + 2);
  }
  flushBand(remaining);
  return result;
}

function edge(line, page) {
  if (line.y <= page.height * .12) return "top";
  if (line.y >= page.height * .88) return "bottom";
  return "";
}
function normalizeHeader(s) {
  return s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}
const PAGE_NUMBER = /^(?:(?:page|pág(?:ina)?|seite|pg\.?)\s*)?[-–—|(\[]?\s*\d{1,4}(?:\s*(?:of|\/|de|von)\s*\d{1,4})?\s*[-–—|)\]]?$/i;

export function findRepeatedLines(pages) {
  const counts = new Map();
  pages.forEach((p) => {
    const seen = new Set();
    for (const l of p.lines) {
      const e = edge(l, p);
      if (!e || l.text.length > 180) continue;
      const key = e + ":" + normalizeHeader(l.text);
      if (!seen.has(key)) { counts.set(key, (counts.get(key) || 0) + 1); seen.add(key); }
    }
  });
  const removed = new Set();
  for (const p of pages) {
    for (const l of p.lines) {
      const e = edge(l, p);
      if (!e) continue;
      const key = e + ":" + normalizeHeader(l.text);
      const count = counts.get(key) || 0;
      if ((pages.length >= 2 && count >= 2 && count >= Math.ceil(pages.length * .5)) || PAGE_NUMBER.test(l.text)) removed.add(l);
    }
  }
  return removed;
}

function listMatch(text) {
  let m = text.match(/^([•●▪▫◦‣∙·○■□➢➤✓✔–—*-])\s+(.+)$/);
  if (m) return { ordered: false, text: m[2] };
  m = text.match(/^[\uF0B7\uF0A7\uF076]\s*(.+)$/);
  if (m) return { ordered: false, text: m[1] };
  m = text.match(/^(\d{1,3})[.)]\s+(.+)$/);
  if (m) return { ordered: true, number: Number(m[1]), text: m[2] };
  return null;
}

export function joinLines(a, b, fixHyphens = true) {
  if (!a) return b;
  if (!b) return a;
  if (fixHyphens && /[\p{L}][-\u00AD]$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b;
  if (a.endsWith("\u00AD")) return a.slice(0, -1) + b;
  if (/[\u3040-\u30ff\u3400-\u9fff]$/.test(a) && /^[\u3040-\u30ff\u3400-\u9fff]/.test(b)) return a + b;
  return a + " " + b;
}

function lineMarkdown(l) {
  if (!l.fragments) return escapeLight(l.text);
  let out = "";
  const merged = [];
  for (const f of l.fragments) {
    const last = merged[merged.length - 1];
    if (last && last.url === f.url) last.text += f.text;
    else merged.push({ ...f });
  }
  for (const f of merged) {
    if (f.url && /^https?:|^mailto:/i.test(f.url) && f.text.trim()) {
      const lead = f.text.match(/^\s*/)[0], trail = f.text.match(/\s*$/)[0];
      out += lead + "[" + escapeLight(f.text.trim()) + "](" + f.url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/ /g, "%20") + ")" + trail;
    } else out += escapeLight(f.text);
  }
  return out.replace(/\s+/g, " ").trim();
}
function escapeLight(s) {
  // Keep ordinary prose readable while preventing accidental HTML or links in extracted text.
  return s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderPDF(doc, options = {}) {
  const pages = doc.pdfPages;
  const removed = options.stripHeaders ? findRepeatedLines(pages) : new Set();
  const freq = new Map();
  for (const p of pages) for (const l of p.lines) {
    if (removed.has(l)) continue;
    freq.set(l.size, (freq.get(l.size) || 0) + l.text.length);
  }
  const body = [...freq].sort((a, b) => b[1] - a[1])[0]?.[0] || 11;
  const isHeading = (l) => l.size >= body * 1.17 && l.text.length <= 180 && !l.mono;
  const headingSizes = [...new Set(pages.flatMap((p) => p.lines.filter((l) => !removed.has(l) && isHeading(l)).map((l) => l.size)))].sort((a, b) => b - a);

  const pageBlocks = pages.map((p) => {
    const lines = p.lines.filter((l) => !removed.has(l));
    const blocks = [];
    const bodyEnds = lines.filter((l) => !isHeading(l)).map((l) => l.end).sort((a, b) => a - b);
    const right = bodyEnds.length ? bodyEnds[Math.floor((bodyEnds.length - 1) * .8)] : p.width;
    let prev = null;

    // Typical baseline spacing on this page.
    const gaps = [];
    for (let i = 1; i < lines.length; i++) {
      const d = lines[i].y - lines[i - 1].y;
      if (d > 0 && d < lines[i].size * 2.2 && !isHeading(lines[i])) gaps.push(d / lines[i].size);
    }
    gaps.sort((a, b) => a - b);
    const typical = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1.2;

    for (const l of lines) {
      const last = blocks[blocks.length - 1];
      const text = lineMarkdown(l);
      const gap = prev ? l.y - prev.y : 0;
      const nearby = prev && !l.columnStart && gap > 0 && gap <= Math.max(l.size, prev.size) * Math.max(1.65, typical * 1.35);
      if (isHeading(l)) {
        const level = Math.min(6, headingSizes.indexOf(l.size) + 1);
        if (last?.type === "heading" && prev && nearby && prev.size === l.size) last.text = joinLines(last.text, escapeLight(l.text), options.fixHyphens);
        else blocks.push({ type: "heading", level, text: escapeLight(l.text) });
      } else if (l.mono) {
        if (last?.type === "code" && prev?.mono && gap > 0 && gap < l.size * 3) last.text += "\n" + l.text;
        else blocks.push({ type: "code", text: l.text });
      } else {
        const lm = listMatch(l.text);
        if (lm) {
          let content = lm.text;
          if (l.fragments) {
            const prefixLength = l.text.length - lm.text.length;
            const stripped = text.replace(/^(?:[•●▪▫◦‣∙·○■□➢➤✓✔–—*-]|\d{1,3}[.)]|[\uF0B7\uF0A7\uF076])\s*/, "");
            content = prefixLength >= 0 ? stripped : content;
          }
          const item = { type: "list", text: l.fragments ? content : escapeLight(content), level: 0, ordered: lm.ordered, number: lm.number, x: l.x };
          // Determine nesting from consecutive list indentation.
          let prevList = last?.type === "list" ? last : null;
          if (prevList) {
            let start = blocks.length - 1;
            while (start > 0 && blocks[start - 1].type === "list") start--;
            const xs = blocks[start].stack || [{ x: blocks[start].x, level: 0 }];
            const stack = [...(blocks[blocks.length - 1].stack || xs)];
            while (stack.length > 1 && item.x < stack[stack.length - 1].x - 5) stack.pop();
            if (item.x > stack[stack.length - 1].x + 8) stack.push({ x: item.x, level: stack[stack.length - 1].level + 1 });
            item.level = stack[stack.length - 1].level;
            item.stack = stack;
          }
          blocks.push(item);
        } else {
          let continuation = false;
          if (last && prev && (last.type === "paragraph" || last.type === "list")) {
            const sameSize = Math.abs(prev.size - l.size) <= Math.max(1, prev.size * .15);
            const prevEnded = /[.!?:;。！？]["'”’)\]]?$/.test(prev.text);
            const shortPrevious = prev.end < right - Math.max(35, prev.size * 4);
            const indented = last.type === "paragraph" && l.x > prev.x + l.size * .8;
            const startsLower = /^\p{Ll}/u.test(l.text);
            if (nearby && sameSize) {
              if (last.type === "list") continuation = l.x >= last.x - 2 && (!prevEnded || startsLower);
              else continuation = !indented && (!(prevEnded && (shortPrevious || gap > l.size * typical * 1.25)) || startsLower);
            } else if (l.columnStart && last.type === "paragraph" && sameSize && !prevEnded && startsLower) continuation = true;
          }
          if (continuation) last.text = joinLines(last.text, text, options.fixHyphens);
          else blocks.push({ type: "paragraph", text });
        }
      }
      prev = l;
    }
    return blocks;
  });

  const sections = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const blocks = pageBlocks[i];
    if (!options.pageMarkers && sections.length && blocks.length) {
      const previousSection = sections[sections.length - 1];
      const a = previousSection.blocks[previousSection.blocks.length - 1];
      const b = blocks[0];
      if (a?.type === "paragraph" && b.type === "paragraph" && !/[.!?:;。！？]["'”’)\]]?$/.test(a.text) && /^\p{Ll}/u.test(b.text)) {
        previousSection.blocks[previousSection.blocks.length - 1] = { ...a, text: joinLines(a.text, b.text, options.fixHyphens), endPage: p.number };
        previousSection.endPage = p.number;
        blocks.shift();
      }
    }
    sections.push({ blocks: [...blocks], page: p.number, endPage: p.number });
  }

  // Keep per-section metadata; merged continuation is stored in the earlier section.
  return sections.map((s) => {
    const md = blocksToMarkdown(s.blocks.map((b) => {
      if (b.type === "heading") return "#".repeat(b.level) + " " + b.text;
      if (b.type === "list") return { text: b.text, level: b.level, ordered: b.ordered, number: b.number };
      if (b.type === "code") return fenceCode(b.text);
      return b.text.replace(/^(#{1,6}\s|>\s)/, "\\$1");
    }));
    const meta = { page: s.page };
    if (s.endPage !== s.page) meta.page_end = s.endPage;
    const marker = options.pageMarkers && (md || pages.length <= 1 && md) ? "<!-- Page " + s.page + " -->" : "";
    return { text: [marker, md].filter(Boolean).join("\n\n"), meta };
  });
}


