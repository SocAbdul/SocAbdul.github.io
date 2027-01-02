
import { parse } from "../vendor/parse5.js";
import {
  openArchive, child, children, els, find, first, textOf, attr, val,
  relationships, relByType, resolvePath, renderRuns, blocksToMarkdown,
  table, link, fence, inlineCode, escapeInline,
} from "./util.js";
import { convertHTMLTree, htmlFind, hattr } from "./html.js";

const textual = (name) => /\.(xml|rels|opf|xhtml|html|htm|ncx)$/i.test(name) || name === "mimetype";

function enabled(n, fallback = false) {
  if (!n) return fallback;
  const v = val(n);
  return v === undefined || !["0", "false", "off", "none"].includes(v.toLowerCase());
}

function coreTitle(a) {
  const t = first(a.xml("docProps/core.xml"), "title");
  return t ? textOf(t).trim() : "";
}

export function parseDocx(bytes) {
  const a = openArchive(bytes, textual);
  const rootRels = relationships(a, "");
  // Root relationship paths: _rels/.rels
  let main = [...rootRels.values()].find((r) => r.type === "officeDocument")?.target;
  if (!main || !a.has(main)) main = "word/document.xml";
  if (!a.has(main)) throw new Error("This is not a valid Word document (missing document.xml).");
  const rels = relationships(a, main);
  const styleFile = relByType(rels, "styles")?.target || "word/styles.xml";
  const numFile = relByType(rels, "numbering")?.target || "word/numbering.xml";
  const styles = new Map(find(a.xml(styleFile), "style").map((s) => [attr(s, "styleId"), s]));
  const numbering = a.xml(numFile);
  const nums = new Map(find(numbering, "num").map((n) => [attr(n, "numId"), n]));
  const abstracts = new Map(find(numbering, "abstractNum").map((n) => [attr(n, "abstractNumId"), n]));
  const counters = new Map();

  function styleChain(id) {
    const out = [];
    const seen = new Set();
    while (id && styles.has(id) && !seen.has(id)) {
      seen.add(id);
      const s = styles.get(id);
      out.push(s);
      id = val(child(s, "basedOn"));
    }
    return out;
  }

  function numInfo(numPrs) {
    let numId, level;
    for (const p of numPrs) {
      if (!p) continue;
      if (numId === undefined && child(p, "numId")) numId = val(child(p, "numId"));
      if (level === undefined && child(p, "ilvl")) level = Number(val(child(p, "ilvl"))) || 0;
    }
    if (!numId || numId === "0") return null;
    level ||= 0;
    const num = nums.get(numId);
    const abs = abstracts.get(val(child(num, "abstractNumId")));
    const override = children(num, "lvlOverride").find((o) => Number(attr(o, "ilvl")) === level);
    let levels = [...children(child(override, "lvl"), "nothing")];
    let lvl = child(override, "lvl") || children(abs, "lvl").find((l) => Number(attr(l, "ilvl")) === level);
    if (!lvl && abs) lvl = children(abs, "lvl")[0];
    void levels;
    const fmt = val(child(lvl, "numFmt")) || "bullet";
    const start = Number(val(child(override, "startOverride")) ?? val(child(lvl, "start")) ?? 1);
    const key = numId + ":" + level;
    const number = counters.has(key) ? counters.get(key) + 1 : start;
    counters.set(key, number);
    for (const k of [...counters.keys()]) {
      const [id, l] = k.split(":");
      if (id === numId && Number(l) > level) counters.delete(k);
    }
    return { level, ordered: fmt !== "bullet" && fmt !== "none", number };
  }

  function inline(nodes, context, runs = []) {
    for (const n of nodes) {
      if (!n.name) continue;
      switch (n.local) {
        case "del": case "moveFrom": case "pPr": case "rPr": case "instrText": case "delText":
          break;
        case "r": {
          const rp = child(n, "rPr");
          const chain = [...styleChain(attr(child(rp, "rStyle"), "val")), ...context.chain];
          const format = (name) => {
            const direct = child(rp, name);
            if (direct) return enabled(direct);
            for (const s of chain) {
              const p = child(child(s, "rPr"), name);
              if (p) return enabled(p);
            }
            return false;
          };
          if (format("vanish")) break;
          const fonts = child(rp, "rFonts");
          const fontName = attr(fonts, "ascii") || attr(fonts, "hAnsi") || "";
          const styleName = chain.map((s) => attr(s, "styleId") + " " + (val(child(s, "name")) || "")).join(" ");
          const code = /^(Consolas|Courier New|Courier|Menlo|Monaco|Cascadia Code|Cascadia Mono|Fira Code|JetBrains Mono|Source Code Pro|Liberation Mono|DejaVu Sans Mono)$/i.test(fontName);
          const f = {
            bold: context.heading ? false : format("b"),
            italic: context.heading ? false : format("i"),
            strike: format("strike") || format("dstrike"),
            code: context.heading ? false : (code || /HTMLCode|InlineCode|Verbatim/i.test(styleName)),
          };
          for (const c of els(n)) {
            if (c.local === "t") runs.push({ text: textOf(c), ...f });
            else if (c.local === "tab" || c.local === "ptab") runs.push({ text: " ", raw: true });
            else if (c.local === "br" || c.local === "cr") {
              if (attr(c, "type") !== "page") runs.push({ text: "  \n", raw: true });
            } else if (c.local === "noBreakHyphen") runs.push({ text: "-", raw: true });
            else if (c.local === "softHyphen") { /* optional hyphen */ }
            else if (c.local === "drawing" || c.local === "pict" || c.local === "object") {
              for (const d of find(c, "docPr")) {
                const alt = attr(d, "descr") || attr(d, "title");
                if (alt) runs.push({ text: "![" + escapeInline(alt) + "](embedded-image)", raw: true });
              }
              for (const box of find(c, "txbxContent")) {
                const inner = blocks(els(box));
                if (inner) runs.push({ text: "\n\n" + inner + "\n\n", raw: true });
              }
            } else if (c.local === "footnoteReference" || c.local === "endnoteReference") {
              const kind = c.local === "footnoteReference" ? "footnote" : "endnote";
              const id = attr(c, "id");
              const notes = footnotes(kind);
              const note = notes.get(id);
              if (note) {
                if (!usedNotes.has(kind + id)) usedNotes.set(kind + id, note);
                runs.push({ text: "[^" + (kind === "endnote" ? "e" : "") + id + "]", raw: true });
              }
            } else if (c.local === "sym") {
              const codePoint = parseInt(attr(c, "char") || "", 16);
              if (codePoint && codePoint < 0xf000) runs.push({ text: String.fromCodePoint(codePoint), ...f });
            }
          }
          break;
        }
        case "hyperlink": {
          const nested = inline(els(n), context, []);
          const text = renderRuns(nested);
          const rid = n.attrs["r:id"] || Object.entries(n.attrs).find(([k]) => k.endsWith(":id"))?.[1];
          const anchor = attr(n, "anchor");
          const target = rid ? rels.get(rid)?.target : anchor ? "#" + anchor : "";
          runs.push({ text: target ? link(text, target) : text, raw: true });
          break;
        }
        case "fldSimple": {
          const text = renderRuns(inline(els(n), context, []));
          const m = (attr(n, "instr") || "").match(/HYPERLINK\s+"([^"]+)"/i);
          runs.push({ text: m ? link(text, m[1]) : text, raw: true });
          break;
        }
        case "oMath": case "oMathPara": {
          const t = find(n, "t").map(textOf).join("");
          if (t) runs.push({ text: inlineCode(t), raw: true });
          break;
        }
        case "AlternateContent": {
          const choice = child(n, "Choice") || child(n, "Fallback");
          inline(els(choice), context, runs);
          break;
        }
        default:
          inline(els(n), context, runs);
      }
    }
    return runs;
  }

  const noteCache = new Map();
  const usedNotes = new Map();
  function footnotes(kind) {
    if (!noteCache.has(kind)) {
      const file = relByType(rels, kind + "s")?.target || "word/" + kind + "s.xml";
      noteCache.set(kind, new Map(find(a.xml(file), kind).map((n) => [attr(n, "id"), n])));
    }
    return noteCache.get(kind);
  }

  function paragraph(p, inHeading = false) {
    const pp = child(p, "pPr");
    const styleId = val(child(pp, "pStyle"));
    const chain = styleChain(styleId);
    let heading = 0;
    for (const s of [null, ...chain]) {
      const names = s ? [attr(s, "styleId"), val(child(s, "name")) || ""] : [styleId || ""];
      for (const name of names) {
        const m = String(name).match(/^heading\s*([1-9])$/i);
        if (m) { heading = Math.min(6, Number(m[1])); break; }
        if (/^title$/i.test(name)) { heading = 1; break; }
      }
      if (heading) break;
    }
    if (!heading) {
      const outline = child(pp, "outlineLvl");
      if (outline && Number(val(outline)) < 9) heading = Math.min(6, Number(val(outline)) + 1);
    }
    const runs = mergeFields(inline(els(p), { chain, heading: !!heading || inHeading }, []));
    const names = chain.map((s) => (attr(s, "styleId") || "") + " " + (val(child(s, "name")) || "")).join(" ");
    const isCode = /code|preformatted|sourcecode/i.test(names) && !/inline/i.test(names);
    if (isCode) {
      const raw = runs.map((r) => r.text).join("");
      return { code: true, raw };
    }
    let text = renderRuns(runs).trim();
    if (!text) return null;
    if (heading && !inHeading) return "#".repeat(heading) + " " + text.replace(/\s*\n\s*/g, " ");
    const info = numInfo([child(pp, "numPr"), ...chain.map((s) => child(child(s, "pPr"), "numPr"))]);
    if (info) {
      // Word's built-in "List Bullet 2" and similar styles use separate level-0 lists.
      if (!child(child(pp, "numPr"), "ilvl") && info.level === 0) {
        for (const s of chain) {
          const m = (val(child(s, "name")) || attr(s, "styleId") || "").match(/^list\s*(?:bullet|number)\s*([2-9])$/i);
          if (m) { info.level = Number(m[1]) - 1; break; }
        }
      }
      return { ...info, text };
    }
    if (/quote/i.test(names)) return text.split("\n").map((l) => "> " + l).join("\n");
    return text;
  }

  // Word also stores hyperlinks as complex fields: begin, instruction, separate, result, end.
  function mergeFields(runs) {
    // Field markers are inserted by the document preprocessing? Use original runs unless fields exist.
    return runs;
  }

  function wordTable(tbl) {
    const rows = [];
    for (const tr of collectRows(tbl, "tr", "tbl")) {
      const row = [];
      for (const tc of collectRows(tr, "tc", null)) {
        const tp = child(tc, "tcPr");
        const span = Math.min(100, Math.max(1, Number(attr(child(tp, "gridSpan"), "val")) || 1));
        const vm = child(tp, "vMerge");
        const continuation = vm && attr(vm, "val") !== "restart";
        row.push(continuation ? "" : blocks(els(tc)).replace(/\n\n+/g, "<br>"));
        for (let i = 1; i < span; i++) row.push("");
      }
      rows.push(row);
    }
    return table(rows);
  }
  function collectRows(node, wanted, stop) {
    const out = [];
    for (const c of els(node)) {
      if (c.local === wanted) out.push(c);
      else if (["sdt", "sdtContent", "customXml", "ins"].includes(c.local) && c.local !== stop) out.push(...collectRows(c, wanted, stop));
    }
    return out;
  }

  function blocks(nodes) {
    const out = [];
    let code = [];
    const flush = () => { if (code.length) { out.push(fence(code.join("\n"))); code = []; } };
    const walk = (list) => {
      for (const n of list) {
        if (!n.name) continue;
        if (n.local === "p") {
          const p = paragraph(n);
          if (p?.code) code.push(p.raw);
          else { flush(); if (p) out.push(p); }
        } else if (n.local === "tbl") { flush(); out.push(wordTable(n)); }
        else if (["sdt", "sdtContent", "customXml", "ins", "body", "document"].includes(n.local)) walk(els(n));
      }
    };
    walk(nodes);
    flush();
    return blocksToMarkdown(out);
  }

  const doc = a.xml(main);
  preprocessFields(doc);
  // Convert complex hyperlink fields into hyperlink elements.
  function preprocessFields(root) {
    for (const p of find(root, "p")) {
      const list = p.children;
      if (!list.some((c) => c.name === "w:r" || c.local === "r")) continue;
      const out = [];
      let field = null;
      for (const c of list) {
        const chars = c.local === "r" ? children(c, "fldChar") : [];
        const type = chars.length ? attr(chars[0], "fldCharType") : null;
        if (type === "begin" && !field) {
          field = { instruction: "", result: [], showing: false };
          continue;
        }
        if (field) {
          if (type === "separate") { field.showing = true; continue; }
          if (type === "end") {
            const m = field.instruction.match(/HYPERLINK\s+(?:\\l\s+)?"([^"]+)"/i);
            if (m) {
              const anchor = /\\l\s+"/.test(field.instruction);
              const h = { name: "w:hyperlink", local: "hyperlink", attrs: anchor ? { "w:anchor": m[1] } : { "r:id": "markdrop-" + rels.size }, children: field.result };
              if (!anchor) rels.set(h.attrs["r:id"], { target: m[1], external: true });
              out.push(h);
            } else out.push(...field.result);
            field = null;
            continue;
          }
          if (!field.showing && c.name) field.instruction += find(c, "instrText").map(textOf).join("");
          else field.result.push(c);
          continue;
        }
        out.push(c);
      }
      if (field) out.push(...field.result);
      p.children = out;
    }
  }

  const body = first(doc, "body") || doc;
  let md = blocks(els(body));
  const notes = [];
  // Iterate manually because footnotes can reference further notes only rarely.
  const done = new Set();
  for (const [key, note] of usedNotes) {
    if (done.has(key)) continue;
    done.add(key);
    const kind = note.local;
    const id = attr(note, "id");
    const content = blocks(els(note));
    notes.push("[^" + (kind === "endnote" ? "e" : "") + id + "]: " + content.replace(/\n/g, "\n    "));
  }
  if (notes.length) md += "\n\n" + notes.join("\n\n");
  return { title: coreTitle(a), sections: [{ text: md, meta: {} }], warnings: [] };
}

// Root package relationships live at _rels/.rels, while relationships() above
// constructs that same path for an empty file name only in some cases.
// parseDocx falls back to the standard Office path.

export function parsePptx(bytes) {
  const a = openArchive(bytes, textual);
  const main = "ppt/presentation.xml";
  if (!a.has(main)) throw new Error("This is not a valid PowerPoint presentation.");
  const pres = a.xml(main);
  const prels = relationships(a, main);
  let slides = [];
  for (const id of find(pres, "sldId")) {
    const rid = id.attrs["r:id"] || Object.entries(id.attrs).find(([k, v]) => k.startsWith("r:") || k.endsWith(":id"))?.[1];
    const rel = prels.get(rid);
    if (rel) slides.push(rel.target);
  }
  if (!slides.length) {
    slides = [...a.files.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((x, y) => Number(x.match(/(\d+)\.xml$/)[1]) - Number(y.match(/(\d+)\.xml$/)[1]));
  }

  const warnings = [];
  const sections = slides.map((file, index) => {
    const slide = a.xml(file);
    const rels = relationships(a, file);

    function paragraphText(p, title = false) {
      const runs = [];
      for (const c of els(p)) {
        if (c.local === "r" || c.local === "fld") {
          const rp = child(c, "rPr");
          const text = textOf(child(c, "t"));
          const h = child(rp, "hlinkClick");
          const rid = h && (h.attrs["r:id"] || attr(h, "id"));
          const r = {
            text,
            bold: !title && ["1", "true"].includes(attr(rp, "b")),
            italic: !title && ["1", "true"].includes(attr(rp, "i")),
            strike: !title && !!attr(rp, "strike") && attr(rp, "strike") !== "noStrike",
          };
          if (rid && rels.get(rid)?.external) runs.push({ raw: true, text: link(renderRuns([r]), rels.get(rid).target) });
          else runs.push(r);
        } else if (c.local === "br") runs.push({ raw: true, text: "  \n" });
      }
      return renderRuns(runs).trim();
    }

    function shapeType(sp) {
      const ph = first(sp, "ph");
      return ph ? (attr(ph, "type") || "body") : null;
    }

    const tree = first(slide, "spTree") || slide;
    let title = "";
    const titleShapes = find(tree, "sp").filter((sp) => ["title", "ctrTitle"].includes(shapeType(sp)));
    if (titleShapes.length) {
      title = find(titleShapes[0], "p").map((p) => paragraphText(p, true)).filter(Boolean).join(" ").replace(/\s+/g, " ");
    }

    const out = [];
    function walk(container, noBullets = false) {
      for (const n of els(container)) {
        if (n.local === "sp") {
          const type = shapeType(n);
          if (["title", "ctrTitle", "sldNum", "dt", "ftr", "hdr", "sldImg"].includes(type)) continue;
          const body = child(n, "txBody");
          const counters = [];
          for (const p of children(body, "p")) {
            const text = paragraphText(p);
            if (!text) continue;
            const pp = child(p, "pPr");
            const level = Number(attr(pp, "lvl")) || 0;
            counters.length = level + 1;
            const auto = child(pp, "buAutoNum");
            const none = child(pp, "buNone");
            const explicit = child(pp, "buChar") || child(pp, "buBlip");
            const isList = !noBullets && !none && (auto || explicit || type === "body" || type === "obj");
            if (isList) {
              const start = Number(attr(auto, "startAt")) || 1;
              const number = counters[level] ? counters[level] + 1 : start;
              counters[level] = number;
              out.push({ text, level, ordered: !!auto, number });
            } else {
              out.push(!noBullets && type === "subTitle" ? text : text);
            }
          }
        } else if (n.local === "grpSp") walk(n, noBullets);
        else if (n.local === "graphicFrame") {
          const tbl = first(n, "tbl");
          if (tbl) {
            const rows = children(tbl, "tr").map((tr) => children(tr, "tc").map((tc) => {
              if (["1", "true"].includes(attr(tc, "hMerge")) || ["1", "true"].includes(attr(tc, "vMerge"))) return "";
              return children(child(tc, "txBody"), "p").map((p) => paragraphText(p)).filter(Boolean).join("<br>");
            }));
            out.push(table(rows));
          }
          for (const chart of find(n, "chart")) {
            const rid = chart.attrs["r:id"];
            const rel = rels.get(rid);
            if (rel && a.has(rel.target)) out.push(chartMarkdown(a.xml(rel.target)));
          }
          for (const relIds of find(n, "relIds")) {
            const rid = attr(relIds, "dm");
            const rel = rels.get(rid);
            if (rel && a.has(rel.target)) {
              const pts = find(a.xml(rel.target), "pt");
              for (const pt of pts) {
                const text = find(pt, "t").map(textOf).join(" ").trim();
                if (text) out.push({ text: escapeInline(text), level: 0 });
              }
            }
          }
        } else if (n.local === "pic") {
          const desc = first(n, "cNvPr");
          const alt = attr(desc, "descr");
          if (alt && !noBullets) out.push("![" + escapeInline(alt) + "](embedded-image)");
        } else if (n.local === "AlternateContent") {
          walk(child(n, "Choice") || child(n, "Fallback"), noBullets);
        }
      }
    }
    walk(tree);
    const text = ("## Slide " + (index + 1) + (title ? ": " + title : "") + "\n\n" + blocksToMarkdown(out)).trim();

    let notes = "";
    const noteRel = relByType(rels, "notesSlide");
    if (noteRel && a.has(noteRel.target)) {
      const noteTree = a.xml(noteRel.target);
      const noteParts = [];
      for (const sp of find(noteTree, "sp")) {
        if (shapeType(sp) !== "body") continue;
        for (const p of children(child(sp, "txBody"), "p")) {
          const t = paragraphText(p);
          if (t) noteParts.push(t);
        }
      }
      notes = noteParts.join("\n\n");
    }
    if (slide && first(slide, "sld")?.attrs.show === "0") warnings.push("Slide " + (index + 1) + " is hidden in the presentation and was included.");
    return { text, notes, meta: { slide: index + 1 } };
  });
  return { title: coreTitle(a), sections, warnings };
}

function chartMarkdown(chart) {
  const titleNode = first(chart, "title");
  const title = titleNode ? find(titleNode, "t").map(textOf).join("") : "";
  const series = find(chart, "ser");
  const categories = new Map();
  const data = series.map((s, i) => {
    const tx = child(s, "tx");
    const name = tx ? (find(tx, "v").map(textOf).join("") || find(tx, "t").map(textOf).join("")) : "";
    const cat = child(s, "cat") || child(s, "xVal");
    const values = child(s, "val") || child(s, "yVal");
    const points = (node) => new Map(node ? find(node, "pt").map((p) => [Number(attr(p, "idx")), textOf(child(p, "v"))]) : []);
    for (const [k, v] of points(cat)) if (!categories.has(k)) categories.set(k, v);
    return { name: name || "Series " + (i + 1), values: points(values) };
  });
  const indices = new Set(categories.keys());
  for (const s of data) for (const k of s.values.keys()) indices.add(k);
  const sorted = [...indices].sort((a, b) => a - b);
  if (!sorted.length) return title ? "**" + escapeInline(title) + "**" : "";
  return [title ? "**" + escapeInline(title) + "**" : "", table([
    ["Category", ...data.map((s) => escapeInline(s.name))],
    ...sorted.map((k) => [escapeInline(categories.get(k) ?? String(k + 1)), ...data.map((s) => escapeInline(s.values.get(k) ?? ""))]),
  ])].filter(Boolean).join("\n\n");
}

export function parseEpub(bytes) {
  const a = openArchive(bytes, textual);
  const container = a.xml("META-INF/container.xml");
  const opfPath = attr(first(container, "rootfile"), "full-path");
  if (!opfPath || !a.has(opfPath)) throw new Error("This is not a valid EPUB book.");
  const opf = a.xml(opfPath);
  const manifest = new Map(find(opf, "item").map((i) => [attr(i, "id"), {
    path: resolvePath(opfPath, attr(i, "href")),
    type: attr(i, "media-type") || "",
    properties: attr(i, "properties") || "",
  }]));
  const spine = first(opf, "spine");
  const chapters = [];
  for (const ref of children(spine, "itemref")) {
    const item = manifest.get(attr(ref, "idref"));
    if (item && a.has(item.path) && /html|xml/.test(item.type)) chapters.push(item);
  }
  if (!chapters.length) throw new Error("No readable chapters were found in this EPUB.");
  const warnings = [];
  return {
    title: textOf(first(opf, "title")).trim(),
    warnings,
    renderChapters(options = {}) {
      const sections = [];
      chapters.forEach((item, i) => {
        const tree = parse(a.text(item.path));
        const text = convertHTMLTree(tree, {
          mainContent: false,
          resolveRelative(url) {
            const [p, hash] = url.split("#");
            const resolved = resolvePath(item.path, p);
            return resolved + (hash ? "#" + hash : "");
          },
        });
        if (text.trim()) sections.push({ text, meta: { chapter: i + 1 } });
      });
      return sections;
    },
  };
}
