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

export interface MountCtx {
  state: Record<string, unknown>;
  setState: (partial: Record<string, unknown>) => void;
}

export interface IslandBinding {
  index: number;
  attr: string;
  prop: string;
  /** 对象条件类映射：类名 -> 作用域变量名；存在时优先于 prop 字符串类 */
  classMap?: Record<string, string>;
}

export interface StructureBlockDef {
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
  /** 片段 HTML 模板（保留 {{}} 占位符） */
  template: string;
}

/** 父 -> 子 props 绑定：子组件第 index 个实例的 childProp <- 父作用域 parentProp 表达式 */
export interface ChildBinding {
  child: string;
  index: number;
  childProp: string;
  parentProp: string;
}

export interface IslandDef {
  emits: string[];
  baseClass?: string;
  variantProp?: string;
  variants?: string[];
  /** 编译期注入的初始内部状态 */
  state?: Record<string, unknown>;
  /** 根元素属性绑定映射：attr <- 作用域变量 */
  bindings?: IslandBinding[];
  /** 运行时结构块（@if/@each）元信息 */
  blocks?: StructureBlockDef[];
  /** 父 -> 子 props 绑定，刷新时由运行时求值父作用域并下推 */
  childBindings?: ChildBinding[];
  mount(root: HTMLElement, props: Record<string, unknown>, ctx: MountCtx): void;
}

interface IslandRegistryEntry {
  def: IslandDef;
}

/** @each 单个已挂载项：key、节点组与其作用域快照，供 diff 复用 */
interface EachItem {
  key: string;
  nodes: Node[];
  scope: Record<string, unknown>;
}

interface IslandInstance {
  def: IslandDef;
  props: Record<string, unknown>;
  state: Record<string, unknown>;
  scope: Record<string, unknown>;
  /** 各绑定元素当前由 :class 写入的类名，按 bindIndex 记录，刷新时先清旧再补新 */
  boundClasses: Record<number, string[]>;
  /** 含插值的文本节点及其原始模板（保留 {{}} 占位符，供每次刷新重渲染） */
  textNodes: { node: Text; template: string }[];
  /** 各结构块当前已挂载的实例节点，按 blockIndex 记录，重建时先移除 */
  blockNodes: Record<number, Node[]>;
  /** @each 块的 key -> 已挂载项缓存；命中 key 时复用旧节点，不销毁重建 */
  blockItems: Record<number, Map<string, EachItem>>;
}

const registry = new Map<string, IslandRegistryEntry>();
const instances = new Map<HTMLElement, IslandInstance>();

export function island(name: string, def: IslandDef): void {
  registry.set(name, { def });
}

export function emit(el: HTMLElement, eventName: string, payload?: unknown): void {
  const entry = registry.get(el.dataset.mistIsland ?? "");
  if (!entry) return;
  if (!entry.def.emits.includes(eventName)) {
    console.warn(`[Mist] 事件 "${eventName}" 未在组件 emits 中声明`);
    return;
  }
  el.dispatchEvent(
    new CustomEvent(`mist:${eventName}`, {
      detail: payload,
      bubbles: true,
      cancelable: false
    })
  );
}

function applyInterpolate(root: HTMLElement, scope: Record<string, unknown>, inst: IslandInstance): void {
  // 首次遍历记录含占位符的文本节点及其原始模板；之后按模板重渲染，避免占位符被抹除后无法刷新
  if (inst.textNodes.length === 0) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n: Text | null;
    while ((n = walker.nextNode() as Text | null)) {
      if (n.textContent?.includes("{{")) {
        inst.textNodes.push({ node: n, template: n.textContent });
      }
    }
  }
  for (const { node, template } of inst.textNodes) {
    node.textContent = template.replace(/\{\{\s*([\s\S]+?)\s*\}\}/g, (_, expr) => String(evalNode(expr, scope) ?? ""));
  }
}

/** 按 props 追加 variant 样式类；先清掉旧 variant 类再补新的 */
function applyVariant(el: HTMLElement, def: IslandDef, props: Record<string, unknown>) {
  if (!def.baseClass || !def.variantProp) return;
  for (const v of def.variants ?? []) {
    el.classList.remove(`${def.baseClass}--${v}`);
  }
  const v = props[def.variantProp];
  if (typeof v === "string" && def.variants?.includes(v)) {
    el.classList.add(`${def.baseClass}--${v}`);
  }
}

/** 按作用域落地/刷新绑定元素的属性与 class；class 先清旧绑定类再补新，不动基础类 */
function applyBindings(root: HTMLElement, inst: IslandInstance, scope: Record<string, unknown>): void {
  for (const b of inst.def.bindings ?? []) {
    // 根元素自身也可能带绑定标记：先匹配 root，再在后代中查找
    let target: Element | null =
      root.getAttribute("data-mist-bind") === String(b.index)
        ? root
        : root.querySelector(`[data-mist-bind="${b.index}"]`);
    if (!target) continue;
    const val = evalNode(b.prop, scope);
    if (b.attr === "class") {
      const prev = inst.boundClasses[b.index] ?? [];
      for (const c of prev) target.classList.remove(c);
      let next: string[];
      if (b.classMap) {
        next = Object.entries(b.classMap)
          .filter(([, v]) => Boolean(resolvePath(scope, v)))
          .map(([cls]) => cls);
      } else {
        next = typeof val === "string" ? val.trim().split(/\s+/).filter(Boolean) : [];
      }
      next.forEach(c => target.classList.add(c));
      inst.boundClasses[b.index] = next;
      continue;
    }
    if (val === true) {
      target.setAttribute(b.attr, "");
    } else if (val === false || val === undefined || val === null) {
      target.removeAttribute(b.attr);
    } else {
      target.setAttribute(b.attr, String(val));
    }
  }
}

/** 填充片段子树内的文本插值（纯标识符），按给定作用域替换 */
function fillFragment(container: DocumentFragment, scope: Record<string, unknown>): void {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let n: Text | null;
  while ((n = walker.nextNode() as Text | null)) {
    n.textContent = n.textContent!.replace(/\{\{\s*([\s\S]+?)\s*\}\}/g, (_, expr) => String(evalNode(expr, scope) ?? ""));
  }
}

/** 由片段模板 HTML 生成已插值的节点数组 */
function renderFragment(template: string, scope: Record<string, unknown>): Node[] {
  const tpl = document.createElement("template");
  tpl.innerHTML = template;
  fillFragment(tpl.content, scope);
  return Array.from(tpl.content.childNodes);
}

/** 收集节点组内全部文本节点（文档序），用于复用项之间一一对应回填 */
function collectTextNodes(nodes: Node[]): Text[] {
  const out: Text[] = [];
  for (const n of nodes) {
    const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    let t: Text | null;
    while ((t = walker.nextNode() as Text | null)) out.push(t);
  }
  return out;
}

/** 计算 @each 项的复用 key：优先 :key 表达式；原始值取自身；对象无 key 回退位置索引 */
function itemKey(itemValue: unknown, block: StructureBlockDef, index: number, itemName: string): string {
  if (block.key) {
    const v = evalNode(block.key, { [itemName]: itemValue });
    if (v != null) return String(v);
  }
  if (itemValue != null && typeof itemValue !== "object") return String(itemValue);
  return `__idx_${index}`;
}

/** 复用旧节点组：按同模板文本节点位置，把新作用域下的文本回填到旧节点（保留旧 DOM 身份） */
function refreshItemText(oldNodes: Node[], freshNodes: Node[]): void {
  const oldText = collectTextNodes(oldNodes);
  const freshText = collectTextNodes(freshNodes);
  for (let i = 0; i < oldText.length; i++) {
    if (freshText[i]) oldText[i].textContent = freshText[i].textContent;
  }
}

/** 按作用域落地/刷新结构块：@if 显隐重建；@each 按 key diff 复用旧节点（B1：项内绑定/事件/子组件暂不支持） */
function applyBlocks(root: HTMLElement, inst: IslandInstance, scope: Record<string, unknown>): void {
  for (const block of inst.def.blocks ?? []) {
    const anchor = root.querySelector<HTMLTemplateElement>(`template[data-mist-block="${block.index}"]`);
    if (!anchor || !anchor.parentNode) continue;

    if (block.kind === "if") {
      const old = inst.blockNodes[block.index] ?? [];
      old.forEach(n => n.parentNode?.removeChild(n));
      inst.blockNodes[block.index] = [];
      if (!truthy(evalNode(block.cond ?? "", scope))) continue;
      const nodes = renderFragment(block.template, scope);
      anchor.after(...nodes);
      inst.blockNodes[block.index] = nodes;
      continue;
    }

    // @each：按 key diff。命中复用旧 DOM 节点并刷新文本；消失项移除；新增项渲染；按新顺序挪动
    const list = Array.isArray(scope[block.list ?? ""]) ? (scope[block.list ?? ""] as unknown[]) : [];
    const itemName = block.item ?? "item";
    const prevMap = inst.blockItems[block.index] ?? new Map<string, EachItem>();
    const nextMap = new Map<string, EachItem>();
    const ordered: EachItem[] = [];

    list.forEach((itemValue, index) => {
      const key = itemKey(itemValue, block, index, itemName);
      const itemScope = { ...scope, [itemName]: itemValue };
      const prev = prevMap.get(key);
      let item: EachItem;
      if (prev) {
        prev.scope = itemScope;
        refreshItemText(prev.nodes, renderFragment(block.template, itemScope));
        item = prev;
      } else {
        item = { key, nodes: renderFragment(block.template, itemScope), scope: itemScope };
      }
      nextMap.set(key, item);
      ordered.push(item);
    });

    for (const [k, oldItem] of prevMap) {
      if (!nextMap.has(k)) oldItem.nodes.forEach(n => n.parentNode?.removeChild(n));
    }

    let cursor: ChildNode = anchor;
    for (const item of ordered) {
      cursor.after(...item.nodes);
      const last = item.nodes[item.nodes.length - 1] as ChildNode | undefined;
      if (last) cursor = last;
    }

    inst.blockItems[block.index] = nextMap;
    inst.blockNodes[block.index] = ordered.flatMap(x => x.nodes);
  }
}

/** 按 childBindings 把父当前作用域求值后下推给子实例；子 update 内部会继续向孙级递归 */
function pushChildren(root: HTMLElement, inst: IslandInstance, scope: Record<string, unknown>): void {
  for (const b of inst.def.childBindings ?? []) {
    const childEl = root.querySelectorAll<HTMLElement>(`[data-mist-island="${b.child}"]`)[b.index];
    if (!childEl) continue;
    const value = evalNode(b.parentProp, scope);
    update(childEl, { [b.childProp]: value });
  }
}

function readProps(el: HTMLElement): Record<string, unknown> {
  const rawProps = el.dataset.mistProps ?? "{}";
  try {
    return JSON.parse(rawProps);
  } catch {
    return {};
  }
}

function mountIsland(el: HTMLElement): void {
  const name = el.dataset.mistIsland;
  if (!name) return;
  const entry = registry.get(name);
  if (!entry) return;
  if (el.dataset.mistHydrated === "1") return;
  el.dataset.mistHydrated = "1";

  const props = readProps(el);
  const state = JSON.parse(JSON.stringify(entry.def.state ?? {})) as Record<string, unknown>;
  const scope = { ...props, ...state };
  const inst: IslandInstance = { def: entry.def, props, state, scope, boundClasses: {}, textNodes: [], blockNodes: {}, blockItems: {} };
  instances.set(el, inst);
  applyInterpolate(el, scope, inst);
  applyVariant(el, entry.def, scope);
  applyBindings(el, inst, scope);
  applyBlocks(el, inst, scope);
  pushChildren(el, inst, scope);
  entry.def.mount(el, props, { state, setState: (partial) => setState(el, partial) });
}

/** 父组件把运行时 props 同步给已挂载的子实例；刷新后继续向子级下推 */
export function update(root: HTMLElement, partial: Record<string, unknown>): void {
  const inst = instances.get(root);
  if (!inst) return;
  inst.props = { ...inst.props, ...partial };
  inst.scope = { ...inst.props, ...inst.state };
  applyInterpolate(root, inst.scope, inst);
  applyVariant(root, inst.def, inst.props);
  applyBindings(root, inst, inst.scope);
  applyBlocks(root, inst, inst.scope);
  pushChildren(root, inst, inst.scope);
}

/** 合并内部状态并按最新作用域重跑文本插值（局部刷新，不重建 DOM）；原地合并保持 state 引用 */
export function setState(root: HTMLElement, partial: Record<string, unknown>): void {
  const inst = instances.get(root);
  if (!inst) return;
  Object.assign(inst.state, partial);
  inst.scope = { ...inst.props, ...inst.state };
  applyInterpolate(root, inst.scope, inst);
  applyBindings(root, inst, inst.scope);
  applyBlocks(root, inst, inst.scope);
  pushChildren(root, inst, inst.scope);
}

export function hydrate(root: HTMLElement | Document = document): void {
  const els = Array.from(root.querySelectorAll<HTMLElement>("[data-mist-island]"));
  // 文档序子先父后：父 mount 时子实例已注册，父可通过 Mist.update 同步 props 给子
  els.forEach(mountIsland);
}

declare global {
  interface Window {
    Mist: {
      island: typeof island;
      emit: typeof emit;
      update: typeof update;
      setState: typeof setState;
      hydrate: typeof hydrate;
    };
  }
}

if (typeof window !== "undefined") {
  window.Mist = {
    island,
    emit,
    update,
    setState,
    hydrate
  };
}
