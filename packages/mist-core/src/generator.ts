import fs from "node:fs";
import path from "node:path";
import type { MistComponentIR, PropDef, TemplateNode, ElementNode, AttrNode } from "./ir.js";
import { parseMist } from "./parser.js";
import { validateIR } from "./validator.js";

interface ThemeTokenConfig {
  baseClass: string;
  common: Record<string, string>;
  variant: Record<string, Record<string, string>>;
}
export interface ThemeManifest {
  global: Record<string, Record<string, string>>;
  token: Record<string, ThemeTokenConfig>;
}

/** 把 global.<group>.<key> 编译成 :root 下的 --<group>-<key> 变量 */
export function generateGlobalVars(theme: ThemeManifest): string {
  const lines: string[] = [];
  for (const [group, vars] of Object.entries(theme.global ?? {})) {
    for (const [k, v] of Object.entries(vars)) {
      lines.push(`  --${group}-${k}: ${v};`);
    }
  }
  if (lines.length === 0) return "";
  return `:root {\n${lines.join("\n")}\n}`;
}

function toTsPropType(prop: PropDef): string {
  return prop.type;
}

/** 把 meta 里的默认值字面量解析成 JS 值 */
function parseDefaultValue(raw?: string): unknown {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t.startsWith("[") || (t.startsWith("{") && t.endsWith("}"))) {
    try {
      // 宽松化：单引号转双引号，并给无引号的对象键补双引号
      const json = t
        .replace(/'/g, '"')
        .replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":');
      return JSON.parse(json);
    } catch {
      return t;
    }
  }
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/** 剥掉整体配对的外层括号 */
function stripParens(expr: string): string {
  let t = expr.trim();
  while (t.startsWith("(") && t.endsWith(")")) {
    let depth = 0;
    let closed = true;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === "(") depth++;
      else if (t[i] === ")") {
        depth--;
        if (depth === 0 && i < t.length - 1) { closed = false; break; }
      }
    }
    if (!closed) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}

/** 找顶层（括号深度 0）指定字符位置；无则 -1 */
function topLevelChar(t: string, ch: string): number {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && c === ch) return i;
  }
  return -1;
}

/** 从问号位置之后，按问号深度找配对的顶层冒号 */
function pairedColon(t: string, q: number): number {
  let qDepth = 1;
  for (let i = q + 1; i < t.length; i++) {
    const c = t[i];
    if (c === "?") qDepth++;
    else if (c === ":") { qDepth--; if (qDepth === 0) return i; }
  }
  return -1;
}

/** 路径取值：a.b.c 逐层只读 */
function resolvePath(scope: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = scope[parts[0]];
  for (let i = 1; i < parts.length; i++) {
    if (cur == null) return undefined;
    cur = (cur as Record<string, unknown>)[parts[i]];
  }
  return cur;
}

/** 真值判定：null/undefined/0/空串为假，其余为真 */
function truthy(v: unknown): boolean {
  if (v == null || v === 0 || v === "") return false;
  return Boolean(v);
}

/** 比较运算：两侧均可转为数字时按数值比较，否则按字符串 */
function compare(a: unknown, op: string, b: unknown): boolean {
  const an = Number(a);
  const bn = Number(b);
  const numeric = a !== "" && b !== "" && !Number.isNaN(an) && !Number.isNaN(bn);
  const x: unknown = numeric ? an : a;
  const y: unknown = numeric ? bn : b;
  switch (op) {
    case "==": return x == y;
    case "!=": return x != y;
    case ">": return (x as number) > (y as number);
    case ">=": return (x as number) >= (y as number);
    case "<": return (x as number) < (y as number);
    case "<=": return (x as number) <= (y as number);
    default: return false;
  }
}

/** 递归下降受限表达式解析器：|| > && > 比较 > +拼接 > 一元 ! > 操作数 */
function parseExpr(input: string, scope: Record<string, unknown>): unknown {
  const s = input.trim();
  let i = 0;
  const skip = () => { while (i < s.length && s[i] === " ") i++; };
  const startsOp = (op: string) => s.startsWith(op, i);

  function primary(): unknown {
    skip();
    if (s[i] === "(") {
      i++;
      const v = or();
      skip();
      if (s[i] === ")") i++;
      return v;
    }
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i++];
      let out = "";
      while (i < s.length && s[i] !== q) out += s[i++];
      i++;
      return out;
    }
    const num = /^-?\d+(\.\d+)?/.exec(s.slice(i));
    if (num) { i += num[0].length; return Number(num[0]); }
    const word = /^[\w.]+/.exec(s.slice(i));
    if (word) {
      i += word[0].length;
      if (word[0] === "true") return true;
      if (word[0] === "false") return false;
      return resolvePath(scope, word[0]);
    }
    const rest = s.slice(i);
    i = s.length;
    return rest;
  }

  function unary(): unknown {
    skip();
    if (s[i] === "!") { i++; return !truthy(unary()); }
    return primary();
  }

  function add(): unknown {
    let left = unary();
    skip();
    while (startsOp("+")) {
      i++;
      const right = unary();
      left = String(left ?? "") + String(right ?? "");
      skip();
    }
    return left;
  }

  function cmp(): unknown {
    let left = add();
    skip();
    const ops = [">=", "<=", "==", "!=", ">", "<"];
    for (;;) {
      const op = ops.find(o => startsOp(o));
      if (!op) break;
      i += op.length;
      const right = add();
      left = compare(left, op, right);
      skip();
    }
    return left;
  }

  function and(): unknown {
    let left = cmp();
    skip();
    while (startsOp("&&")) {
      i += 2;
      const right = cmp();
      left = truthy(left) ? right : left;
      skip();
    }
    return left;
  }

  function or(): unknown {
    let left = and();
    skip();
    while (startsOp("||")) {
      i += 2;
      const right = and();
      left = truthy(left) ? left : right;
      skip();
    }
    return left;
  }

  return or();
}

/** 受限表达式求值：顶层三元递归拆分，分支内走解析器；不支持方法调用与乘除减算术 */
function evalNode(expr: string, scope: Record<string, unknown>): unknown {
  const t = stripParens(expr);
  const q = topLevelChar(t, "?");
  if (q >= 0) {
    const cond = parseExpr(t.slice(0, q), scope);
    const colon = pairedColon(t, q);
    if (colon < 0) return t;
    return truthy(cond)
      ? evalNode(t.slice(q + 1, colon), scope)
      : evalNode(t.slice(colon + 1), scope);
  }
  return parseExpr(t, scope);
}

function evalExpr(expr: string, scope: Record<string, unknown>): string {
  return String(evalNode(expr, scope) ?? "");
}

/** 递归渲染上下文：跨层级复用，loading 用于检测循环引用 */
interface RenderCtx {
  theme: ThemeManifest;
  loading: Set<string>;
}

/** 组件节点属性转为传入 props：字面量直接取值，prop 绑定取父级 props */
function attrsToProps(attrs: AttrNode[], parentProps: Record<string, unknown>): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const a of attrs) {
    if (a.kind === "static") {
      props[a.name] = parseDefaultValue(a.value);
    } else if (a.kind === "prop") {
      props[a.name] = parentProps[a.value];
    }
  }
  return props;
}

/** 按相对路径加载并校验子组件，返回 IR 与绝对路径 */
function loadChild(relPath: string, baseDir: string, ctx: RenderCtx): { ir: MistComponentIR; absPath: string } {
  const absPath = path.resolve(baseDir, relPath);
  if (ctx.loading.has(absPath)) {
    throw new Error(`[Mist] 检测到组件循环引用: ${absPath}`);
  }
  ctx.loading.add(absPath);
  const source = fs.readFileSync(absPath, "utf-8");
  const ir = parseMist(source);
  validateIR(ir);
  return { ir, absPath };
}

export function generateDts(ir: MistComponentIR): string {
  const { meta } = ir;
  const propLines: string[] = [];
  for (const [k, def] of Object.entries(meta.props) as [string, PropDef][]) {
    const optional = def.defaultValue !== undefined ? "?" : "";
    propLines.push(`  ${k}${optional}: ${toTsPropType(def)};`);
  }
  return `export interface ${meta.name}Props {
${propLines.join("\n")}
}
export declare function ${meta.name}(props: ${meta.name}Props): HTMLElement;
`;
}

/** 按单个 token 生成样式块；token 样式属设计系统层，可跨组件复用 */
export function generateTokenCss(tokenName: string, theme: ThemeManifest): string {
  const tokenCfg = theme.token[tokenName];
  if (!tokenCfg) return "";

  const lines: string[] = [];
  const base = tokenCfg.baseClass;

  const commonDecls = Object.entries(tokenCfg.common)
    .map(([k, v]) => `  ${k}: ${v};`);
  lines.push(`.${base} {
${commonDecls.join("\n")}
}`);

  for (const [vName, styles] of Object.entries(tokenCfg.variant)) {
    const variantDecls = Object.entries(styles)
      .map(([k, v]) => `  ${k}: ${v};`);
    lines.push(`.${base}--${vName} {
${variantDecls.join("\n")}
}`);
  }
  return lines.join("\n\n");
}

export function generateCss(ir: MistComponentIR, theme: ThemeManifest): string {
  if (!ir.style) return "";
  return generateTokenCss(ir.style.token, theme);
}

/** 递归收集组件及其嵌套子组件用到的全部 token 名（含循环引用保护） */
export function collectTokens(ir: MistComponentIR, baseDir: string, loading: Set<string> = new Set<string>()): string[] {
  const tokens: string[] = [];
  if (ir.style) tokens.push(ir.style.token);

  const imports = ir.meta.imports ?? {};
  for (const relPath of Object.values(imports)) {
    const absPath = path.resolve(baseDir, relPath);
    if (loading.has(absPath)) continue;
    loading.add(absPath);
    const childSource = fs.readFileSync(absPath, "utf-8");
    const childIr = parseMist(childSource);
    tokens.push(...collectTokens(childIr, path.dirname(absPath), loading));
  }
  return tokens;
}

/** 递归收集依赖的 island 子组件名（去重，含循环引用保护）；静态子组件无需引入 JS */
export function collectIslandChildren(ir: MistComponentIR, baseDir: string, loading: Set<string> = new Set<string>()): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const walk = (node: MistComponentIR, dir: string) => {
    const imports = node.meta.imports ?? {};
    for (const relPath of Object.values(imports)) {
      const absPath = path.resolve(dir, relPath);
      if (loading.has(absPath)) continue;
      loading.add(absPath);
      const childIr = parseMist(fs.readFileSync(absPath, "utf-8"));
      if (childIr.island && !seen.has(childIr.meta.name)) {
        seen.add(childIr.meta.name);
        names.push(childIr.meta.name);
      }
      walk(childIr, path.dirname(absPath));
    }
  };
  walk(ir, baseDir);
  return names;
}

interface EventBinding {
  /** 原生事件所在元素序号（data-mist-evt）；子组件冒泡事件为 -1，挂 root */
  index: number;
  event: string;
  handler: string;
}

function collectBindings(
  node: TemplateNode,
  events: EventBinding[],
  childEvents: EventBinding[],
  interpolations: Set<string>,
  propBindings: Set<string>,
  evtCounter: { i: number }
) {
  if (node.kind === "text") {
    if (node.binding) interpolations.add(node.binding);
    return;
  }
  const el = node as ElementNode;
  for (const a of el.attrs) {
    if (a.kind === "event") {
      // 子组件标签上的 @event：监听其 mist: 冒泡事件，挂 root；自身 DOM 标签：定位到具体元素绑定
      if (el.component) {
        childEvents.push({ index: -1, event: a.name.slice(1), handler: a.value });
      } else {
        if (el.evtIndex === undefined) el.evtIndex = evtCounter.i++;
        events.push({ index: el.evtIndex, event: a.name, handler: a.value });
      }
    } else if (a.kind === "prop" && !el.component) {
      propBindings.add(a.value);
    }
  }
  for (const child of node.children) {
    collectBindings(child, events, childEvents, interpolations, propBindings, evtCounter);
  }
}

interface ChildPropBinding {
  child: string;
  index: number;
  childProp: string;
  parentProp: string;
}

interface ElementBinding {
  index: number;
  attr: string;
  prop: string;
  /** 对象条件类映射：类名 -> 作用域变量名；存在时优先于 prop 字符串类 */
  classMap?: Record<string, string>;
}

/** 解析 `:class="{ active: on, danger: over }"` 形式的对象字面量；非对象返回 null。值暂限标识符 */
function parseClassObject(raw: string): Record<string, string> | null {
  const t = raw.trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return null;
  const inner = t.slice(1, -1).trim();
  if (!inner) return {};
  const map: Record<string, string> = {};
  for (const pair of inner.split(",")) {
    const p = pair.trim();
    if (!p) continue;
    const idx = p.indexOf(":");
    if (idx < 0) return null;
    const cls = p.slice(0, idx).trim().replace(/^["']|["']$/g, "");
    const varName = p.slice(idx + 1).trim();
    if (!/^[\w.]+$/.test(varName) || !cls) return null;
    map[cls] = varName;
  }
  return map;
}

interface StructureBlock {
  index: number;
  kind: "if" | "each";
  /** @if 条件变量名 */
  cond?: string;
  /** @each 项变量名 */
  item?: string;
  /** @each 列表变量名 */
  list?: string;
  /** @each 复用 key（字段名） */
  key?: string;
  /** 片段 HTML 模板（保留 {{}} 占位符），generateAll 渲染后填充 */
  template?: string;
  /** 内部引用：对应 IR 元素，生成片段模板后剥离，不进产物 */
  el?: ElementNode;
}

/** 遍历原生元素收集 prop 绑定，分配 bindIndex（子组件节点跳过） */
function collectElementBindings(node: TemplateNode, bindings: ElementBinding[], next: { i: number }): void {
  if (node.kind === "text") return;
  const el = node as ElementNode;
  if (!el.component) {
    const propAttrs = el.attrs.filter(a => a.kind === "prop");
    if (propAttrs.length > 0) {
      el.bindIndex = next.i++;
      for (const a of propAttrs) {
        if (a.name === "class") {
          const classMap = parseClassObject(a.value);
          if (classMap) {
            bindings.push({ index: el.bindIndex, attr: "class", prop: "", classMap });
            continue;
          }
        }
        bindings.push({ index: el.bindIndex, attr: a.name, prop: a.value });
      }
    }
  }
  for (const child of el.children) {
    collectElementBindings(child, bindings, next);
  }
}

/** 遍历原生元素收集 @if/@each 结构块，分配 blockIndex（子组件节点跳过） */
function collectStructureBlocks(node: TemplateNode, blocks: StructureBlock[], next: { i: number }): void {
  if (node.kind === "text") return;
  const el = node as ElementNode;
  if (el.if || el.each) {
    const block: StructureBlock = { index: next.i++, kind: el.if ? "if" : "each", el };
    el.blockIndex = block.index;
    if (el.if) block.cond = el.if;
    if (el.each) {
      block.item = el.each.item;
      block.list = el.each.list;
      block.key = el.each.key;
    }
    blocks.push(block);
  }
  for (const child of el.children) {
    collectStructureBlocks(child, blocks, next);
  }
}

/** 对子 IR 跑一遍收集，仅在节点上分配 bindIndex/evtIndex/blockIndex 标记（结果数组丢弃），供内嵌骨架渲染写标记 */
function annotateIR(ir: MistComponentIR): void {
  if (!ir.template) return;
  collectElementBindings(ir.template, [], { i: 0 });
  collectStructureBlocks(ir.template, [], { i: 0 });
  collectBindings(ir.template, [], [], new Set(), new Set(), { i: 0 });
}

/** 收集子组件标签上的 :prop 绑定，按同类子组件出现顺序编号，供父 mount 内同步 */
function collectChildPropBindings(node: TemplateNode, out: ChildPropBinding[], counters: Record<string, number>): void {
  if (node.kind === "text") return;
  const el = node as ElementNode;
  if (el.component) {
    const index = counters[el.component] ?? 0;
    counters[el.component] = index + 1;
    for (const a of el.attrs) {
      if (a.kind === "prop") {
        out.push({ child: el.component, index, childProp: a.name, parentProp: a.value });
      }
    }
  }
  for (const child of el.children) {
    collectChildPropBindings(child, out, counters);
  }
}

export function generateIslandJs(ir: MistComponentIR, theme: ThemeManifest, baseDir: string = ".", elementBindings: ElementBinding[] = [], structureBlocks: StructureBlock[] = [], events: EventBinding[] = [], childEvents: EventBinding[] = []): string {
  if (!ir.island || !ir.script || !ir.template) return "";
  const { meta } = ir;

  // 递归收集依赖的 island 子组件，父 JS 顶部静态引入，保证子注册先于父挂载
  const childNames = collectIslandChildren(ir, baseDir);
  const importLines = childNames.map(n => `import "./${n}.js";`).join("\n");
  // 事件绑定由 generateAll 统一收集后传入（evtIndex 需先于骨架渲染分配）

  // 子组件 :prop 绑定：父 mount 后把父运行时 props 同步给对应子实例
  const childBindings: ChildPropBinding[] = [];
  collectChildPropBindings(ir.template, childBindings, {});

  const eventAttachCode: string[] = [];
  for (const { index, event, handler } of events) {
    const nativeEvent = event.slice(1);
    const varName = `__evt_${index}`;
    eventAttachCode.push(`const ${varName} = root.matches('[data-mist-evt="${index}"]') ? root : root.querySelector('[data-mist-evt="${index}"]');`);
    eventAttachCode.push(`if (${varName}) ${varName}.addEventListener("${nativeEvent}", ${handler});`);
  }
  // 子组件 mist: 事件沿冒泡到达父 root，委托给父 script 中的 handler
  for (const { event, handler } of childEvents) {
    eventAttachCode.push(`root.addEventListener("mist:${event}", ${handler});`);
  }

  // 根元素属性/class 绑定统一由运行时 applyBindings 落地，不在此挂 root 属性

  // 按同类子组件出现顺序定位子 root，把父 props 同步给子实例
  const syncCode: string[] = [];
  for (const b of childBindings) {
    const varName = `__c_${b.child}_${b.index}`;
    syncCode.push(`const ${varName} = root.querySelectorAll('[data-mist-island="${b.child}"]')[${b.index}];`);
    syncCode.push(`if (${varName}) Mist.update(${varName}, { ${b.childProp}: props.${b.parentProp} });`);
  }

  // 用户脚本原样输出：emit/setState 由 mount 内注入的同名局部别名解析。
  // 不再做全局正则替换——那会误伤 foo.emit()、字符串里的 "emit(" 和注释。
  const compiledScript = ir.script;

  // variant 元信息：baseClass、绑定的 prop 名、可用 variant 列表
  let baseClass = "";
  let variantProp: string | undefined;
  let variants: string[] = [];
  if (ir.style) {
    const tokenCfg = theme.token[ir.style.token];
    if (tokenCfg) {
      baseClass = tokenCfg.baseClass;
      variants = Object.keys(tokenCfg.variant);
    }
    variantProp = ir.style.variant;
  }

  const stateInit: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(meta.state)) {
    stateInit[k] = parseDefaultValue(def.defaultValue);
  }

  // 元素级 prop 绑定映射由 generateAll 统一收集后传入，含根元素与子元素
  const metaLines: string[] = [`emits: ${JSON.stringify(meta.emits)}`];
  if (Object.keys(stateInit).length) metaLines.push(`state: ${JSON.stringify(stateInit)}`);
  if (elementBindings.length) metaLines.push(`bindings: ${JSON.stringify(elementBindings)}`);
  if (structureBlocks.length) {
    const serializable = structureBlocks.map(({ el, ...b }) => b);
    metaLines.push(`blocks: ${JSON.stringify(serializable)}`);
  }
  if (baseClass) metaLines.push(`baseClass: ${JSON.stringify(baseClass)}`);
  if (variantProp) metaLines.push(`variantProp: ${JSON.stringify(variantProp)}`);
  if (variants.length) metaLines.push(`variants: ${JSON.stringify(variants)}`);

  const header = importLines ? `${importLines}\n` : "";
  return `${header}Mist.island("${meta.name}", {
  ${metaLines.join(",\n  ")},
  mount(root, props, ctx) {
    const state = ctx.state;
    const emit = (...args) => Mist.emit(root, ...args);
    const setState = (partial) => Mist.setState(root, partial);
${compiledScript}
    ${eventAttachCode.join("\n    ")}
    ${syncCode.join("\n    ")}
  }
});
`;
}

/** 提取根元素模板上的 class：静态类 + 静态期可求值的字符串绑定类 */
function extractTemplateClasses(root: ElementNode, props: Record<string, unknown>, staticRender: boolean): string[] {
  const classes: string[] = [];
  for (const a of root.attrs) {
    if (a.name !== "class") continue;
    if (a.kind === "static") {
      classes.push(...a.value.trim().split(/\s+/).filter(Boolean));
    } else if (a.kind === "prop" && staticRender) {
      const v = evalNode(a.value, props);
      if (typeof v === "string") classes.push(...v.trim().split(/\s+/).filter(Boolean));
    }
  }
  return classes;
}

/** 渲染单个属性；静态组件用默认值落地，island 组件的 prop/event 交给运行时 */
function renderAttr(a: AttrNode, props: Record<string, unknown>, staticRender: boolean): string | null {
  if (a.kind === "static") return `${a.name}="${a.value}"`;
  if (a.kind === "event") return null;
  // prop 绑定：目标属性名取 a.name，绑定表达式取 a.value
  const target = a.name;
  if (!staticRender) return null;
  const val = evalNode(a.value, props);
  if (val === true) return target; // 布尔属性落地为裸属性
  if (val === false || val === undefined || val === null) return null;
  return `${target}="${String(val)}"`;
}

function renderElement(
  el: ElementNode,
  props: Record<string, unknown>,
  staticRender: boolean,
  ctx: RenderCtx,
  baseDir: string,
  imports: Record<string, string>
): string {
  // 子组件引用：递归加载并渲染成 HTML 片段
  if (el.component) {
    const relPath = imports[el.component];
    if (!relPath) {
      throw new Error(`[Mist] 子组件 "${el.component}" 未在 imports 中声明`);
    }
    const { ir: childIr, absPath } = loadChild(relPath, baseDir, ctx);
    annotateIR(childIr);
    const childProps = attrsToProps(el.attrs, props);
    return generateHtmlFragment(childIr, ctx.theme, path.dirname(absPath), childProps, ctx);
  }

  const { tag, attrs, children } = el;
  const classParts: string[] = [];
  const otherAttrs: string[] = [];
  for (const a of attrs) {
    // 对象条件类：静态期按真值落地；island 交运行时 bindings 处理
    if (a.name === "class" && a.kind === "prop") {
      const classMap = parseClassObject(a.value);
      if (classMap) {
        if (staticRender) {
          for (const [cls, v] of Object.entries(classMap)) {
            if (Boolean(resolvePath(props, v))) classParts.push(cls);
          }
        }
        continue;
      }
    }
    const rendered = renderAttr(a, props, staticRender);
    if (!rendered) continue;
    if (a.name === "class") {
      const m = rendered.match(/^class="(.*)"$/);
      if (m) classParts.push(...m[1].trim().split(/\s+/).filter(Boolean));
    } else {
      otherAttrs.push(rendered);
    }
  }
  // island 骨架：带绑定的元素写入 data-mist-bind 标记，供运行时定位
  if (!staticRender && el.bindIndex !== undefined) {
    otherAttrs.push(`data-mist-bind="${el.bindIndex}"`);
  }
  // island 骨架：带事件的元素写入 data-mist-evt 标记，供运行时定位绑定监听
  if (!staticRender && el.evtIndex !== undefined) {
    otherAttrs.push(`data-mist-evt="${el.evtIndex}"`);
  }
  const attrStrs = [
    ...(classParts.length ? [`class="${classParts.join(" ")}"`] : []),
    ...otherAttrs
  ];
  const childHtml = children.map(c => renderNode(c, props, staticRender, ctx, baseDir, imports)).join("");
  return `<${tag} ${attrStrs.join(" ")}>${childHtml}</${tag}>`;
}

function renderNode(
  node: TemplateNode,
  props: Record<string, unknown>,
  staticRender: boolean,
  ctx: RenderCtx,
  baseDir: string,
  imports: Record<string, string>
): string {
  if (node.kind === "text") {
    if (node.binding) {
      return staticRender ? String(props[node.binding] ?? "") : `{{${node.binding}}}`;
    }
    if (node.expr) {
      return staticRender ? evalExpr(node.expr, props) : `{{${node.expr}}}`;
    }
    return node.value;
  }

  const el = node as ElementNode;

  // island 骨架：结构块（@if/@each）位置写 <template> 锚点，片段由运行时重建
  if (!staticRender && el.blockIndex !== undefined) {
    return `<template data-mist-block="${el.blockIndex}"></template>`;
  }

  // 条件渲染：静态编译期按真值求值；island 骨架保留，条件留待运行时渲染
  if (el.if && staticRender && !truthy(evalNode(el.if, props))) {
    return "";
  }

  // 列表渲染：静态编译期遍历数组展开，item 进入当前作用域；island 本轮单次占位
  if (el.each) {
    const { item, list } = el.each;
    if (staticRender) {
      const arr = props[list];
      if (!Array.isArray(arr)) return "";
      return arr.map(itemValue => {
        const itemProps = { ...props, [item]: itemValue };
        return renderElement(el, itemProps, staticRender, ctx, baseDir, imports);
      }).join("");
    }
  }

  return renderElement(el, props, staticRender, ctx, baseDir, imports);
}

export function generateHtmlFragment(
  ir: MistComponentIR,
  theme: ThemeManifest,
  baseDir: string = ".",
  overrideProps?: Record<string, unknown>,
  ctx?: RenderCtx
): string {
  if (!ir.template) return "";

  // 收集 props 默认值，再合并外部传入覆盖
  const defaultProps: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(ir.meta.props) as [string, PropDef][]) {
    const v = parseDefaultValue(def.defaultValue);
    if (v !== undefined) defaultProps[k] = v;
  }
  const props = { ...defaultProps, ...(overrideProps ?? {}) };
  const staticRender = !ir.island;

  const context: RenderCtx = ctx ?? { theme, loading: new Set<string>() };
  const imports = ir.meta.imports ?? {};

  let html = renderNode(ir.template, props, staticRender, context, baseDir, imports);

  const rootEl = ir.template.kind === "element" ? (ir.template as ElementNode) : null;
  const templateClasses = rootEl ? extractTemplateClasses(rootEl, props, staticRender) : [];

  const extras: string[] = [];

  if (ir.style) {
    const tokenCfg = theme.token[ir.style.token];
    if (tokenCfg) {
      const baseClass = tokenCfg.baseClass;
      const clsParts = [baseClass];
      // 静态组件：按生效 variant 直接拼上 variant 类
      if (staticRender && ir.style.variant) {
        const v = props[ir.style.variant];
        const variants = Object.keys(tokenCfg.variant);
        if (typeof v === "string" && variants.includes(v)) {
          clsParts.push(`${baseClass}--${v}`);
        }
      }
      // 模板手写/绑定的 class 追加在 token 类之后，不去重 token 自身类
      clsParts.push(...templateClasses);
      extras.push(`class="${clsParts.join(" ")}"`);
    }
  }
  // 无 token 的组件：模板 class 由 renderElement 直接输出，不在此重复注入

  // island 挂载标记与 style 解耦：无样式的 island 同样需要被运行时水合
  if (!staticRender) {
    // 合并子默认值与父传入的字面量 props（绑定型 prop 的运行时值留待后续）
    const propsJson = JSON.stringify(props);
    extras.push(`data-mist-island="${ir.meta.name}" data-mist-props='${propsJson}'`);
  }

  if (extras.length) {
    // 清除开标签上模板已有的 class，避免与合并后的 class 重复
    html = html.replace(/^<(\w+)([^>]*?)\sclass="[^"]*"/, `<$1$2`);
    html = html.replace(/^<(\w+)/, `<$1 ${extras.join(" ")}`);
  }
  return html;
}

export function generateAll(ir: MistComponentIR, theme: ThemeManifest, baseDir: string = ".") {
  // 先统一收集元素级绑定并分配 bindIndex，HTML 骨架写标记、JS 输出绑定元信息
  const elementBindings: ElementBinding[] = [];
  if (ir.template) collectElementBindings(ir.template, elementBindings, { i: 0 });

  // 收集 @if/@each 结构块，分配 blockIndex；骨架写锚点、片段模板由 runtime 重建
  const structureBlocks: StructureBlock[] = [];
  if (ir.template) collectStructureBlocks(ir.template, structureBlocks, { i: 0 });

  // 收集事件绑定，分配 evtIndex；骨架写 data-mist-evt 标记、JS 定位元素绑定监听
  const events: EventBinding[] = [];
  const childEvents: EventBinding[] = [];
  if (ir.template) {
    collectBindings(ir.template, events, childEvents, new Set(), new Set(), { i: 0 });
  }

  // 默认 props：用于离线渲染结构块片段模板（占位符保留给运行时填充）
  const defaultProps: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(ir.meta.props) as [string, PropDef][]) {
    const v = parseDefaultValue(def.defaultValue);
    if (v !== undefined) defaultProps[k] = v;
  }
  const ctx: RenderCtx = { theme, loading: new Set() };
  const imports = ir.meta.imports ?? {};
  for (const b of structureBlocks) {
    if (b.el) b.template = renderElement(b.el, defaultProps, false, ctx, baseDir, imports);
  }

  return {
    html: generateHtmlFragment(ir, theme, baseDir),
    css: generateCss(ir, theme),
    js: generateIslandJs(ir, theme, baseDir, elementBindings, structureBlocks, events, childEvents),
    dts: generateDts(ir)
  };
}
