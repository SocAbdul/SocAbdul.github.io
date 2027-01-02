
import { parse, parseFragment } from "../vendor/parse5.js";
import { fence, inlineCode, link, safeURL, mdURL, table, escapeInline, wrap, renderList } from "./util.js";

export const hattr = (n, name) => n?.attrs?.find((a) => a.name === name)?.value;
const kids = (n) => n?.childNodes || [];
const tag = (n) => n?.tagName || "";
const SKIP = new Set(["script", "style", "noscript", "template", "head", "svg", "canvas", "iframe", "object", "embed", "button", "input", "select", "textarea"]);
const BLOCK = new Set(["address","article","aside","blockquote","body","dd","details","div","dl","dt","figcaption","figure","footer","form","h1","h2","h3","h4","h5","h6","header","hr","html","li","main","nav","ol","p","pre","section","summary","table","ul","tr","td","th"]);

export function htmlText(n) {
  if (!n) return "";
  if (n.nodeName === "#text") return n.value;
  if (tag(n) === "br") return "\n";
  return kids(n).map(htmlText).join("");
}
export function htmlFind(n, predicate, out = []) {
  for (const c of kids(n)) {
    if (c.tagName && predicate(c)) out.push(c);
    htmlFind(c, predicate, out);
  }
  return out;
}

function shouldSkip(n, options) {
  const t = tag(n);
  if (SKIP.has(t)) return true;
  if (hattr(n, "hidden") !== undefined || hattr(n, "aria-hidden") === "true") return true;
  if (/(?:^|;)\s*display\s*:\s*none/i.test(hattr(n, "style") || "")) return true;
  if (options.mainContent) {
    const role = hattr(n, "role");
    if (["nav", "footer", "aside", "form"].includes(t) || ["navigation", "banner", "contentinfo", "search"].includes(role)) return true;
  }
  return false;
}

export function htmlToMarkdown(source, options = {}) {
  const full = /<(?:html|body|head|!doctype)\b/i.test(source) || /<!doctype/i.test(source);
  return convertHTMLTree(full ? parse(source) : parseFragment(source), options);
}

export function convertHTMLTree(tree, options = {}) {
  let root = tree;
  let base = options.baseURL || "";
  const baseEl = htmlFind(tree, (n) => tag(n) === "base" && hattr(n, "href"))[0];
  if (baseEl && /^https?:/i.test(hattr(baseEl, "href"))) base = hattr(baseEl, "href");
  if (options.mainContent) {
    const main = htmlFind(tree, (n) => tag(n) === "main" || hattr(n, "role") === "main")[0];
    const articles = htmlFind(tree, (n) => tag(n) === "article");
    if (main) root = main;
    else if (articles.length === 1) root = articles[0];
    else {
      const body = htmlFind(tree, (n) => tag(n) === "body")[0];
      if (body) root = body;
    }
  }

  function resolve(url) {
    if (!url || url.startsWith("#") || /^(?:[a-z][a-z\d+.-]*:)/i.test(url.trim())) return url;
    if (!base) return url;
    if (options.resolveRelative) return options.resolveRelative(url);
    try { return new URL(url, base).href; } catch { return url; }
  }

  const inline = (nodes) => renderChildren(nodes, true).replace(/[ \t]{2,}/g, " ").replace(/ *\n */g, "\n").trim();

  function renderChildren(nodes) {
    return nodes.map(render).join("");
  }

  function normalize(s) {
    return s
      .split("\n").map((line) => {
        // Preserve list indentation and fenced content later; normalize only ordinary spacing.
        return line.replace(/[ \t]+$/g, "");
      }).join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function generic(n, asBlock) {
    let out = "";
    let pendingText = "";
    const protectedBlocks = [];
    // Protect preformatted blocks from whitespace normalization.
    const parts = [];
    let buffer = "";
    const flushBuffer = () => {
      if (!buffer) return;
      let b = buffer.replace(/[ \t]{2,}/g, (m, off, str) => {
        const lineStart = str.lastIndexOf("\n", off - 1) + 1;
        return off === lineStart ? m : " ";
      });
      b = b.split("\n").map((l, i, arr) => {
        if (/^[ ]+(?:[-*]|\d+\.)\s|^    /.test(l)) return l.replace(/\s+$/, "");
        return l.trim();
      }).join("\n");
      b = normalize(b);
      if (b) parts.push(b);
      buffer = "";
    };
    for (const c of kids(n)) {
      if (c.tagName === "pre" && !shouldSkip(c, options)) {
        flushBuffer();
        const code = pre(c);
        if (code) parts.push(code);
      } else buffer += render(c);
    }
    flushBuffer();
    out = parts.join("\n\n");
    void pendingText; void protectedBlocks;
    return asBlock && out ? "\n\n" + out + "\n\n" : out;
  }

  function pre(n) {
    const code = kids(n).find((c) => tag(c) === "code");
    const cls = (hattr(code, "class") || hattr(n, "class") || "");
    const lang = (cls.match(/(?:language-|lang-)([\w+-]+)/) || [])[1] || "";
    return fence(htmlText(n).replace(/^\n/, ""), lang);
  }

  function tidyInline(s) {
    return s.replace(/\s+/g, " ").trim();
  }

  function render(n) {
    if (n.nodeName === "#text") return escapeInline(n.value.replace(/[\t\r\n ]+/g, " "));
    if (!n.tagName || shouldSkip(n, options)) return "";
    const t = tag(n);
    const content = () => renderChildren(kids(n));

    if (/^h[1-6]$/.test(t)) {
      const text = tidyInline(content());
      return text ? "\n\n" + "#".repeat(Number(t[1])) + " " + text + "\n\n" : "";
    }
    switch (t) {
      case "br": return "  \n";
      case "hr": return "\n\n---\n\n";
      case "strong": case "b": return wrap(content(), "**");
      case "em": case "i": case "cite": return wrap(content(), "*");
      case "del": case "s": case "strike": return wrap(content(), "~~");
      case "code": case "kbd": case "samp": return wrapCode(htmlText(n));
      case "pre": return "\n\n" + pre(n) + "\n\n";
      case "a": {
        const href = hattr(n, "href");
        const label = content();
        if (!href) return label;
        const target = resolve(href);
        return link(label.replace(/[\r\n]+/g, " "), target);
      }
      case "img": {
        const alt = escapeInline(hattr(n, "alt") || "");
        const src = safeURL(resolve(hattr(n, "src") || ""), { image: true });
        if (!src) return alt;
        return "![" + alt + "](" + mdURL(src) + ")";
      }
      case "ul": case "ol": {
        const ordered = t === "ol";
        let num = parseInt(hattr(n, "start") || "1", 10) || 1;
        const items = [];
        for (const li of kids(n)) {
          if (!li.tagName) continue;
          if (tag(li) === "ul" || tag(li) === "ol") {
            if (items.length) items[items.length - 1] += render(li);
            else items.push(render(li).trim());
            continue;
          }
          if (shouldSkip(li, options)) continue;
          const v = parseInt(hattr(li, "value") || "", 10);
          if (!Number.isNaN(v)) num = v;
          const marker = ordered ? num++ + ". " : "- ";
          let inner = "";
          let previousBlock = false;
          for (const c of kids(li)) {
            const isBlock = BLOCK.has(tag(c));
            const piece = render(c);
            if (isBlock && inner.trim() && piece.trim()) inner = inner.replace(/\s+$/, "") + (tag(c) === "ul" || tag(c) === "ol" ? "\n" : "\n\n");
            inner += isBlock ? piece.replace(/^\n+/, "") : piece;
            previousBlock = isBlock;
          }
          void previousBlock;
          inner = inner.replace(/\n{3,}/g, "\n\n").replace(/^[ \t]+/, "").trimEnd();
          if (!inner) continue;
          // Preserve leading content; nested list rendering adds two-space indentation.
          const checkbox = kids(li).find((c) => tag(c) === "input" && hattr(c, "type") === "checkbox");
          if (checkbox) inner = (hattr(checkbox, "checked") !== undefined ? "[x] " : "[ ] ") + inner;
          const lines = inner.split("\n");
          items.push(marker + lines[0] + lines.slice(1).map((l) => "\n" + (l.trim() ? " ".repeat(marker.length) + l : "")).join(""));
        }
        return items.length ? "\n\n" + items.join("\n") + "\n\n" : "";
      }
      case "blockquote": {
        const q = generic(n, false);
        return q ? "\n\n" + q.split("\n").map((l) => l ? "> " + l : ">").join("\n") + "\n\n" : "";
      }
      case "table": {
        const rows = [];
        const collect = (node) => {
          for (const c of kids(node)) {
            if (shouldSkip(c, options)) continue;
            if (tag(c) === "tr") rows.push(c);
            else if (["thead", "tbody", "tfoot"].includes(tag(c))) collect(c);
          }
        };
        collect(n);
        const occupied = [];
        rows.forEach((r, ri) => {
          occupied[ri] ||= [];
          let ci = 0;
          for (const c of kids(r)) {
            if (!["td", "th"].includes(tag(c))) continue;
            while (occupied[ri][ci] !== undefined) ci++;
            const cs = Math.min(100, Math.max(1, parseInt(hattr(c, "colspan") || "1", 10) || 1));
            const rs = Math.min(1000, Math.max(1, parseInt(hattr(c, "rowspan") || "1", 10) || 1));
            const text = renderCell(c);
            for (let y = 0; y < rs; y++) {
              occupied[ri + y] ||= [];
              for (let x = 0; x < cs; x++) occupied[ri + y][ci + x] = x === 0 && y === 0 ? text : "";
            }
            ci += cs;
          }
        });
        const caption = kids(n).find((c) => tag(c) === "caption");
        const md = table(occupied.slice(0, rows.length).map((r) => Array.from(r || [], (c) => c ?? "")));
        const cap = caption ? tidyInline(renderChildren(kids(caption))) : "";
        return "\n\n" + [cap ? "**" + cap + "**" : "", md].filter(Boolean).join("\n\n") + "\n\n";
      }
      case "dt": {
        const x = tidyInline(content());
        return x ? "\n\n**" + x + "**\n\n" : "";
      }
      case "figcaption": {
        const x = tidyInline(content());
        return x ? "\n\n*" + x + "*\n\n" : "";
      }
      default: {
        if (n.namespaceURI === "http://www.w3.org/1998/Math/MathML") return tidyInline(htmlText(n));
        if (BLOCK.has(t)) return generic(n, true);
        return content();
      }
    }
  }

  function renderCell(c) {
    const parts = kids(c).map((x) => {
      const r = render(x).trim();
      return r;
    });
    // Keep adjacent inline whitespace by rendering the whole cell first.
    void parts;
    const raw = contentOf(c);
    return raw.split(/\n+/).map((s) => s.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("<br>");
  }
  function contentOf(c) { return renderChildren(kids(c)); }

  void inline; void renderList;
  return generic(root, false);
}

function wrapCode(text) {
  if (!text) return "";
  const normalized = text.replace(/\s+/g, " ");
  if (!normalized.trim()) return normalized;
  const [, a, b, c] = normalized.match(/^(\s*)([\s\S]*?)(\s*)$/);
  return a + inlineCode(b) + c;
}

export function getHTMLTitle(source) {
  const tree = parse(source);
  const title = htmlFind(tree, (n) => tag(n) === "title")[0];
  return title ? htmlText(title).trim() : "";
}
