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

/** 收集 @if 条件变量、@each 列表变量与三元条件变量（each.item 为块级作用域，不计入） */
function collectDirectiveVars(node: TemplateNode, vars: Set<string>) {
  if (node.kind === "text") {
    if (node.expr) {
      const tm = node.expr.match(/^(\w+)\s*\?/);
      if (tm) vars.add(tm[1]);
    }
    return;
  }
  const el = node as ElementNode;
  if (el.if) vars.add(el.if);
  if (el.each) vars.add(el.each.list);
  for (const child of node.children) {
    collectDirectiveVars(child, vars);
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
  // @if / @each 引用的变量应在 props 中声明
  if (ir.template) {
    const vars = new Set<string>();
    collectDirectiveVars(ir.template, vars);
    const propNames = new Set(Object.keys(ir.meta.props));
    for (const v of vars) {
      if (!propNames.has(v)) {
        warnings.push(`[Mist Warn] ${ir.meta.name}: 指令引用变量 "${v}" 未在 props 中声明`);
      }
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
      if (ir.script && !ir.script.includes(`function ${h}`)) {
        throw new Error(`[Mist Validate] ${ir.meta.name}: 模板引用 handler ${h}，script 未定义`);
      }
    }
  }
}
