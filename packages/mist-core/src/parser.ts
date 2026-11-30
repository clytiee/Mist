import type { MistComponentIR, MetaBlock, PropDef, StyleBlock, TemplateNode, AttrNode, AttrKind, ElementNode, TextNode } from "./ir.js";
import { Parser } from "htmlparser2";

const BLOCK_NAMES = ["meta", "style", "script", "template", "island"] as const;
type BlockName = (typeof BLOCK_NAMES)[number];

type RawBlocks = Record<BlockName, string | null>;

export function splitBlocks(source: string): RawBlocks {
  const blocks: RawBlocks = {
    meta: null,
    style: null,
    script: null,
    template: null,
    island: null
  };
  let remaining = source.trim();

  for (const name of BLOCK_NAMES) {
    const prefix = `${name}:`;
    if (!remaining.startsWith(prefix)) continue;
    remaining = remaining.slice(prefix.length).trimStart();

    if (name === "meta" || name === "style") {
      let depth = 0;
      let endIdx = -1;
      for (let i = 0; i < remaining.length; i++) {
        const c = remaining[i];
        if (c === "{") depth++;
        if (c === "}") {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx < 0) throw new Error(`[Mist Parse] ${name}: 括号不匹配`);
      blocks[name] = remaining.slice(0, endIdx + 1);
      remaining = remaining.slice(endIdx + 1).trimStart();
    } else if (name === "island") {
      const m = remaining.match(/^(true|false)/);
      if (!m) throw new Error(`[Mist Parse] island 必须是 true / false`);
      blocks[name] = m[1];
      remaining = remaining.slice(m[0].length).trimStart();
    } else {
      // script / template：下一个块名必须顶格出现（块名顶格、内容缩进是 .mist 的约定），
      // 否则脚本里的 "template:" 字符串或缩进行会把当前块误切断
      let next: { name: BlockName; index: number } | null = null;
      for (const n of BLOCK_NAMES) {
        if (n === name) continue;
        const m = new RegExp(`^${n}:`, "m").exec(remaining);
        if (m && (next === null || m.index < next.index)) next = { name: n, index: m.index };
      }
      let body: string;
      if (next) {
        body = remaining.slice(0, next.index).trim();
        remaining = remaining.slice(next.index).trimStart();
      } else {
        body = remaining.trim();
        remaining = "";
      }
      blocks[name] = body;
    }
  }
  return blocks;
}

/** 按花括号深度提取某关键字对应的 {...} 内层文本，避免贪婪跨块匹配 */
function extractBracedBlock(raw: string, key: string): string | null {
  const start = raw.indexOf(`${key}:`);
  if (start < 0) return null;
  const braceStart = raw.indexOf("{", start);
  if (braceStart < 0) return null;
  let depth = 0;
  for (let i = braceStart; i < raw.length; i++) {
    if (raw[i] === "{") depth++;
    else if (raw[i] === "}") {
      depth--;
      if (depth === 0) return raw.slice(braceStart + 1, i);
    }
  }
  return null;
}

/** 按顶层逗号拆分声明，保护数组字面量内部的逗号 */
function splitDecls(block: string): string[] {
  const decls: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of block) {
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    if (ch === "," && depth === 0) {
      decls.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) decls.push(cur);
  return decls.map(s => s.trim()).filter(Boolean);
}

/** 解析 props / state 这类 `key: type = default` 块，支持单行或多行书写 */
function parsePropBlock(block: string | null): Record<string, PropDef> {
  const out: Record<string, PropDef> = {};
  if (!block) return out;
  for (let line of splitDecls(block)) {
    line = line.replace(/,$/, "").trim();
    if (!line) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx < 0) continue;
    const key = line.slice(0, colonIdx).trim();
    let rest = line.slice(colonIdx + 1).trim();
    let defaultValue: string | undefined;
    const eqIdx = rest.indexOf("=");
    if (eqIdx >= 0) {
      defaultValue = rest.slice(eqIdx + 1).trim();
      rest = rest.slice(0, eqIdx).trim();
    }
    let union: string[] | undefined;
    if (rest.includes("|")) {
      union = rest
        .split("|")
        .map(s => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    }
    out[key] = { type: rest, defaultValue, union };
  }
  return out;
}

function parseMeta(raw: string): MetaBlock {
  const nameMatch = raw.match(/name:\s*"([^"]*)"/);
  if (!nameMatch) throw new Error("[Mist Meta] name 必填");
  const name = nameMatch[1];
  if (!/^[A-Z][a-zA-Z0-9]*$/.test(name)) throw new Error("[Mist Meta] name 必须大驼峰");

  const descMatch = raw.match(/desc:\s*"([^"]*)"/);
  const desc = descMatch ? descMatch[1] : undefined;

  const emits: string[] = [];
  const emitsMatch = raw.match(/emits:\s*\[([^\]]*)\]/);
  if (emitsMatch) {
    const strs = emitsMatch[1].match(/"([^"]*)"/g) ?? [];
    for (const s of strs) emits.push(s.replace(/^"|"$/g, ""));
  }

  const props = parsePropBlock(extractBracedBlock(raw, "props"));
  const state = parsePropBlock(extractBracedBlock(raw, "state"));

  const imports: Record<string, string> = {};
  const importsBlock = extractBracedBlock(raw, "imports");
  if (importsBlock) {
    const pairRe = /(\w+)\s*:\s*"([^"]*)"/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(importsBlock)) !== null) {
      imports[pm[1]] = pm[2];
    }
  }

  return { name, desc, props, state, emits, imports };
}

function parseStyle(raw: string): StyleBlock | null {
  if (!raw) return null;
  const tokenMatch = raw.match(/token:\s*"([^"]*)"/);
  if (!tokenMatch) throw new Error("[Mist Style] token 必填");
  const token = tokenMatch[1];
  let variant: string | undefined;
  const bindMatch = raw.match(/variant:\s*bind\(\s*(\w+)\s*\)/);
  if (bindMatch) variant = bindMatch[1];
  return { token, variant };
}

/** 扫描模板源码，找出自闭合的组件标签（htmlparser2 不会自动闭合自定义标签，会吞掉后续兄弟节点） */
function detectSelfClosingComponents(raw: string, importNames: Set<string>): string[] {
  const found = new Set<string>();
  let i = 0;
  while (i < raw.length) {
    const lt = raw.indexOf("<", i);
    if (lt < 0) break;
    if (raw.startsWith("<!--", lt)) {
      const end = raw.indexOf("-->", lt + 4);
      i = end < 0 ? raw.length : end + 3;
      continue;
    }
    let j = lt + 1;
    let quote: string | null = null;
    while (j < raw.length) {
      const c = raw[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ">") {
        break;
      }
      j++;
    }
    if (j >= raw.length) break;
    const inner = raw.slice(lt + 1, j);
    if (!inner.startsWith("/") && !inner.startsWith("!")) {
      const nameMatch = /^([A-Za-z][\w.-]*)/.exec(inner);
      if (nameMatch && importNames.has(nameMatch[1]) && /\/\s*$/.test(inner)) {
        found.add(nameMatch[1]);
      }
    }
    i = j + 1;
  }
  return [...found];
}

function parseTemplate(raw: string | null, importNames: Set<string>): TemplateNode | null {
  if (!raw) return null;
  const selfClosing = detectSelfClosingComponents(raw, importNames);
  if (selfClosing.length > 0) {
    const names = selfClosing.map(n => `<${n} />`).join("、");
    throw new Error(`[Mist Template] 组件标签 ${names} 不能自闭合：自定义标签不会被 htmlparser2 自动闭合，会导致后续兄弟节点被吞进子组件而静默丢失。请写成 <${selfClosing[0]}></${selfClosing[0]}>。`);
  }
  let root: TemplateNode | null = null;
  const stack: ElementNode[] = [];

  const parser = new Parser({
    onopentag(tag, attrs) {
      const el: ElementNode = {
        kind: "element",
        tag,
        attrs: [],
        children: []
      };
      if (importNames.has(tag)) el.component = tag;
      for (const [attrName, attrVal] of Object.entries(attrs)) {
        const interp = attrVal.match(/^\{\{\s*([\s\S]+?)\s*\}\}$/);
        if (attrName === "@if") {
          el.if = attrVal.trim();
          continue;
        }
        if (attrName === "@each") {
          const m = attrVal.trim().match(/^(\w+)\s+in\s+(\w+)$/);
          if (!m) throw new Error(`[Mist Template] @each 语法应为 "item in list"，收到: ${attrVal}`);
          el.each = { item: m[1], list: m[2] };
          continue;
        }
        if (attrName === ":key" && el.each) {
          el.each.key = interp ? interp[1] : attrVal.trim();
          continue;
        }
        let kind: AttrKind = "static";
        let name = attrName;
        let value = attrVal;
        if (attrName.startsWith("@")) {
          kind = "event";
          value = attrVal;
        } else if (attrName.startsWith(":")) {
          kind = "prop";
          name = attrName.slice(1);
          value = interp ? interp[1] : attrVal;
        } else if (interp) {
          kind = "prop";
          value = interp[1];
        }
        el.attrs.push({ kind, name, value });
      }
      if (stack.length > 0) {
        stack[stack.length - 1].children.push(el);
      } else {
        root = el;
      }
      stack.push(el);
    },
    onclosetag() {
      stack.pop();
    },
    ontext(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      const re = /\{\{\s*([\s\S]*?)\s*\}\}/g;
      let last = 0;
      let m: RegExpExecArray | null;
      const push = (node: TextNode) => {
        if (stack.length > 0) stack[stack.length - 1].children.push(node);
      };
      while ((m = re.exec(trimmed))) {
        if (m.index > last) {
          push({ kind: "text", value: trimmed.slice(last, m.index) });
        }
        const inner = m[1].trim();
        const binding = /^\w+$/.test(inner) ? inner : undefined;
        push({ kind: "text", value: m[0], binding, expr: binding ? undefined : inner });
        last = re.lastIndex;
      }
      if (last < trimmed.length) {
        push({ kind: "text", value: trimmed.slice(last) });
      }
    }
  }, { decodeEntities: true, lowerCaseTags: false });

  parser.write(raw);
  parser.end();

  if (!root) throw new Error("[Mist Template] 无根元素");
  if (stack.length !== 0) throw new Error("[Mist Template] 标签未闭合");
  return root;
}

export function parseMist(source: string): MistComponentIR {
  const blocks = splitBlocks(source);
  if (!blocks.meta) throw new Error("[Mist Parse] 缺少 meta 块");
  const meta = parseMeta(blocks.meta);
  const styleRaw = blocks.style;
  const style = styleRaw ? parseStyle(styleRaw) : null;
  const script = blocks.script;
  const importNames = new Set(Object.keys(meta.imports ?? {}));
  const template = parseTemplate(blocks.template, importNames);
  const island = blocks.island === "true";
  return {
    meta,
    style,
    script,
    template,
    island
  };
}
