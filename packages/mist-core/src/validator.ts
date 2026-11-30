import type { MistComponentIR, TemplateNode, ElementNode } from "./ir.js";

function collectEventHandlers(node: TemplateNode, handlers: Set<string>) {
  if (node.kind !== "element") return;
  for (const a of node.attrs) {
    if (a.kind === "event") {
      handlers.add(a.value);
    }
  }
  for (const child of node.children) {
    collectEventHandlers(child, handlers);
  }
}

/** 从表达式提取根标识符（路径首段），剔除 true/false/数字等字面量 */
function exprRootVars(expr: string, out: Set<string>): void {
  const re = /[A-Za-z_]\w*(?:\.\w*)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    const root = m[0].split(".")[0];
    if (root === "true" || root === "false" || /^\d/.test(root)) continue;
    out.add(root);
  }
}

/** 收集 @if 条件、@each 列表与插值表达式引用的根变量；each.item 为块级作用域，不计入声明检查 */
function collectDirectiveVars(node: TemplateNode, vars: Set<string>, locals: Set<string> = new Set()) {
  if (node.kind === "text") {
    if (node.expr) {
      const roots = new Set<string>();
      exprRootVars(node.expr, roots);
      for (const r of roots) if (!locals.has(r)) vars.add(r);
    }
    return;
  }
  const el = node as ElementNode;
  if (el.if) {
    const roots = new Set<string>();
    exprRootVars(el.if, roots);
    for (const r of roots) if (!locals.has(r)) vars.add(r);
  }
  if (el.each) {
    vars.add(el.each.list);
    const childLocals = new Set(locals);
    childLocals.add(el.each.item);
    for (const child of el.children) collectDirectiveVars(child, vars, childLocals);
    return;
  }
  for (const child of el.children) {
    collectDirectiveVars(child, vars, locals);
  }
}

/** 收集非致命告警（不中断编译） */
export function collectWarnings(ir: MistComponentIR): string[] {
  const warnings: string[] = [];
  // 静态组件在编译期用默认值渲染；必填 prop 无默认值会留空
  if (!ir.island) {
    for (const [k, def] of Object.entries(ir.meta.props)) {
      if (def.defaultValue === undefined) {
        warnings.push(`[Mist Warn] ${ir.meta.name}: 必填 prop "${k}" 无默认值，静态渲染将留空`);
      }
    }
  }
  // @if / @each / 插值引用的变量应在 props 或 state 中声明
  if (ir.template) {
    const vars = new Set<string>();
    collectDirectiveVars(ir.template, vars);
    const declared = new Set([...Object.keys(ir.meta.props), ...Object.keys(ir.meta.state)]);
    for (const v of vars) {
      if (!declared.has(v)) {
        warnings.push(`[Mist Warn] ${ir.meta.name}: 模板引用变量 "${v}" 未在 props/state 中声明`);
      }
    }
  }
  // 联合类型默认值应落在成员内；不合法仅告警，不中断编译
  for (const [k, def] of Object.entries(ir.meta.props)) {
    if (!def.union || def.defaultValue === undefined) continue;
    const raw = def.defaultValue.trim().replace(/^["']|["']$/g, "");
    if (!def.union.includes(raw)) {
      warnings.push(`[Mist Warn] ${ir.meta.name}: prop "${k}" 默认值 "${raw}" 不在联合类型 [${def.union.join(", ")}] 内`);
    }
  }
  return warnings;
}

export function validateIR(ir: MistComponentIR): void {
  if (!ir.island && ir.script) {
    throw new Error(`[Mist Validate] 组件 ${ir.meta.name} 非 island，禁止 script 块`);
  }
  if (!ir.island && Object.keys(ir.meta.state).length > 0) {
    throw new Error(`[Mist Validate] 组件 ${ir.meta.name} 非 island，禁止 state 块`);
  }
  const propNames = new Set(Object.keys(ir.meta.props));
  for (const [k, def] of Object.entries(ir.meta.state)) {
    if (propNames.has(k)) {
      throw new Error(`[Mist Validate] ${ir.meta.name}: state "${k}" 与 prop 重名`);
    }
    if (def.defaultValue === undefined) {
      throw new Error(`[Mist Validate] ${ir.meta.name}: state "${k}" 必须提供初始值`);
    }
  }
  const emitSet = new Set(ir.meta.emits);
  if (emitSet.size !== ir.meta.emits.length) {
    throw new Error(`[Mist Validate] ${ir.meta.name}: emits 存在重复事件`);
  }
  if (ir.style && !ir.style.token) {
    throw new Error(`[Mist Validate] ${ir.meta.name}: style.token 不能为空`);
  }

  if (ir.template && ir.template.kind === "element") {
    const usedHandlers = new Set<string>();
    collectEventHandlers(ir.template, usedHandlers);
    if (usedHandlers.size > 0 && !ir.script) {
      throw new Error(`[Mist Validate] ${ir.meta.name}: 模板绑定事件，但缺少 script 块`);
    }
    for (const h of usedHandlers) {
      // handler 名来自模板属性，转义正则元字符后按完整声明匹配；
      // 不再用 includes("function " + h)，否则 clickableExtra 会被当成 click 已定义
      const escaped = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const handlerRe = new RegExp(`\\bfunction\\s+${escaped}\\s*\\(`);
      if (ir.script && !handlerRe.test(ir.script)) {
        throw new Error(`[Mist Validate] ${ir.meta.name}: 模板引用 handler ${h}，script 未定义`);
      }
    }
  }
}
