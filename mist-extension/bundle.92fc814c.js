/** 剥掉整体配对的外层括号 */
function stripParens(expr) {
    let t = expr.trim();
    while (t.startsWith("(") && t.endsWith(")")) {
        let depth = 0;
        let closed = true;
        for (let i = 0; i < t.length; i++) {
            if (t[i] === "(")
                depth++;
            else if (t[i] === ")") {
                depth--;
                if (depth === 0 && i < t.length - 1) {
                    closed = false;
                    break;
                }
            }
        }
        if (!closed)
            break;
        t = t.slice(1, -1).trim();
    }
    return t;
}
function topLevelChar(t, ch) {
    let depth = 0;
    for (let i = 0; i < t.length; i++) {
        const c = t[i];
        if (c === "(")
            depth++;
        else if (c === ")")
            depth--;
        else if (depth === 0 && c === ch)
            return i;
    }
    return -1;
}
function pairedColon(t, q) {
    let qDepth = 1;
    for (let i = q + 1; i < t.length; i++) {
        const c = t[i];
        if (c === "?")
            qDepth++;
        else if (c === ":") {
            qDepth--;
            if (qDepth === 0)
                return i;
        }
    }
    return -1;
}
/** 路径取值：a.b.c 逐层只读 */
function resolvePath(scope, path) {
    const parts = path.split(".");
    let cur = scope[parts[0]];
    for (let i = 1; i < parts.length; i++) {
        if (cur == null)
            return undefined;
        cur = cur[parts[i]];
    }
    return cur;
}
/** 真值判定：null/undefined/0/空串为假，其余为真 */
function truthy(v) {
    if (v == null || v === 0 || v === "")
        return false;
    return Boolean(v);
}
/** 比较运算：两侧均可转为数字时按数值比较，否则按字符串 */
function compare(a, op, b) {
    const an = Number(a);
    const bn = Number(b);
    const numeric = a !== "" && b !== "" && !Number.isNaN(an) && !Number.isNaN(bn);
    const x = numeric ? an : a;
    const y = numeric ? bn : b;
    switch (op) {
        case "==": return x == y;
        case "!=": return x != y;
        case ">": return x > y;
        case ">=": return x >= y;
        case "<": return x < y;
        case "<=": return x <= y;
        default: return false;
    }
}
/** 递归下降受限表达式解析器：|| > && > 比较 > +拼接 > 一元 ! > 操作数 */
function parseExpr(input, scope) {
    const s = input.trim();
    let i = 0;
    const skip = () => { while (i < s.length && s[i] === " ")
        i++; };
    const startsOp = (op) => s.startsWith(op, i);
    function primary() {
        skip();
        if (s[i] === "(") {
            i++;
            const v = or();
            skip();
            if (s[i] === ")")
                i++;
            return v;
        }
        if (s[i] === '"' || s[i] === "'") {
            const q = s[i++];
            let out = "";
            while (i < s.length && s[i] !== q)
                out += s[i++];
            i++;
            return out;
        }
        const num = /^-?\d+(\.\d+)?/.exec(s.slice(i));
        if (num) {
            i += num[0].length;
            return Number(num[0]);
        }
        const word = /^[\w.]+/.exec(s.slice(i));
        if (word) {
            i += word[0].length;
            if (word[0] === "true")
                return true;
            if (word[0] === "false")
                return false;
            return resolvePath(scope, word[0]);
        }
        const rest = s.slice(i);
        i = s.length;
        return rest;
    }
    function unary() {
        skip();
        if (s[i] === "!") {
            i++;
            return !truthy(unary());
        }
        return primary();
    }
    function add() {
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
    function cmp() {
        let left = add();
        skip();
        const ops = [">=", "<=", "==", "!=", ">", "<"];
        for (;;) {
            const op = ops.find(o => startsOp(o));
            if (!op)
                break;
            i += op.length;
            const right = add();
            left = compare(left, op, right);
            skip();
        }
        return left;
    }
    function and() {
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
    function or() {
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
function evalNode(expr, scope) {
    const t = stripParens(expr);
    const q = topLevelChar(t, "?");
    if (q >= 0) {
        const cond = parseExpr(t.slice(0, q), scope);
        const colon = pairedColon(t, q);
        if (colon < 0)
            return t;
        return truthy(cond)
            ? evalNode(t.slice(q + 1, colon), scope)
            : evalNode(t.slice(colon + 1), scope);
    }
    return parseExpr(t, scope);
}
const registry = new Map();
const instances = new Map();
function island(name, def) {
    registry.set(name, { def });
}
function emit(el, eventName, payload) {
    const entry = registry.get(el.dataset.mistIsland ?? "");
    if (!entry)
        return;
    if (!entry.def.emits.includes(eventName)) {
        console.warn(`[Mist] 事件 "${eventName}" 未在组件 emits 中声明`);
        return;
    }
    el.dispatchEvent(new CustomEvent(`mist:${eventName}`, {
        detail: payload,
        bubbles: true,
        cancelable: false
    }));
}
function applyInterpolate(root, scope, inst) {
    // 首次遍历记录含占位符的文本节点及其原始模板；之后按模板重渲染，避免占位符被抹除后无法刷新
    if (inst.textNodes.length === 0) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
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
function applyVariant(el, def, props) {
    if (!def.baseClass || !def.variantProp)
        return;
    for (const v of def.variants ?? []) {
        el.classList.remove(`${def.baseClass}--${v}`);
    }
    const v = props[def.variantProp];
    if (typeof v === "string" && def.variants?.includes(v)) {
        el.classList.add(`${def.baseClass}--${v}`);
    }
}
/** 按作用域落地/刷新绑定元素的属性与 class；class 先清旧绑定类再补新，不动基础类 */
function applyBindings(root, inst, scope) {
    for (const b of inst.def.bindings ?? []) {
        // 根元素自身也可能带绑定标记：先匹配 root，再在后代中查找
        let target = root.getAttribute("data-mist-bind") === String(b.index)
            ? root
            : root.querySelector(`[data-mist-bind="${b.index}"]`);
        if (!target)
            continue;
        const val = evalNode(b.prop, scope);
        if (b.attr === "class") {
            const prev = inst.boundClasses[b.index] ?? [];
            for (const c of prev)
                target.classList.remove(c);
            let next;
            if (b.classMap) {
                next = Object.entries(b.classMap)
                    .filter(([, v]) => Boolean(resolvePath(scope, v)))
                    .map(([cls]) => cls);
            }
            else {
                next = typeof val === "string" ? val.trim().split(/\s+/).filter(Boolean) : [];
            }
            next.forEach(c => target.classList.add(c));
            inst.boundClasses[b.index] = next;
            continue;
        }
        if (val === true) {
            target.setAttribute(b.attr, "");
        }
        else if (val === false || val === undefined || val === null) {
            target.removeAttribute(b.attr);
        }
        else {
            target.setAttribute(b.attr, String(val));
        }
    }
}
/** 填充片段子树内的文本插值（纯标识符），按给定作用域替换 */
function fillFragment(container, scope) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
        n.textContent = n.textContent.replace(/\{\{\s*([\s\S]+?)\s*\}\}/g, (_, expr) => String(evalNode(expr, scope) ?? ""));
    }
}
/** 由片段模板 HTML 生成已插值的节点数组 */
function renderFragment(template, scope) {
    const tpl = document.createElement("template");
    tpl.innerHTML = template;
    fillFragment(tpl.content, scope);
    return Array.from(tpl.content.childNodes);
}
/** 收集节点组内全部文本节点（文档序），用于复用项之间一一对应回填 */
function collectTextNodes(nodes) {
    const out = [];
    for (const n of nodes) {
        const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
        let t;
        while ((t = walker.nextNode()))
            out.push(t);
    }
    return out;
}
/** 计算 @each 项的复用 key：优先 :key 表达式；原始值取自身；对象无 key 回退位置索引 */
function itemKey(itemValue, block, index, itemName) {
    if (block.key) {
        const v = evalNode(block.key, { [itemName]: itemValue });
        if (v != null)
            return String(v);
    }
    if (itemValue != null && typeof itemValue !== "object")
        return String(itemValue);
    return `__idx_${index}`;
}
/** 复用旧节点组：按同模板文本节点位置，把新作用域下的文本回填到旧节点（保留旧 DOM 身份） */
function refreshItemText(oldNodes, freshNodes) {
    const oldText = collectTextNodes(oldNodes);
    const freshText = collectTextNodes(freshNodes);
    for (let i = 0; i < oldText.length; i++) {
        if (freshText[i])
            oldText[i].textContent = freshText[i].textContent;
    }
}
/** 按作用域落地/刷新结构块：@if 显隐重建；@each 按 key diff 复用旧节点（B1：项内绑定/事件/子组件暂不支持） */
function applyBlocks(root, inst, scope) {
    for (const block of inst.def.blocks ?? []) {
        const anchor = root.querySelector(`template[data-mist-block="${block.index}"]`);
        if (!anchor || !anchor.parentNode)
            continue;
        if (block.kind === "if") {
            const old = inst.blockNodes[block.index] ?? [];
            old.forEach(n => n.parentNode?.removeChild(n));
            inst.blockNodes[block.index] = [];
            if (!truthy(evalNode(block.cond ?? "", scope)))
                continue;
            const nodes = renderFragment(block.template, scope);
            anchor.after(...nodes);
            inst.blockNodes[block.index] = nodes;
            continue;
        }
        // @each：按 key diff。命中复用旧 DOM 节点并刷新文本；消失项移除；新增项渲染；按新顺序挪动
        const list = Array.isArray(scope[block.list ?? ""]) ? scope[block.list ?? ""] : [];
        const itemName = block.item ?? "item";
        const prevMap = inst.blockItems[block.index] ?? new Map();
        const nextMap = new Map();
        const ordered = [];
        list.forEach((itemValue, index) => {
            const key = itemKey(itemValue, block, index, itemName);
            const itemScope = { ...scope, [itemName]: itemValue };
            const prev = prevMap.get(key);
            let item;
            if (prev) {
                prev.scope = itemScope;
                refreshItemText(prev.nodes, renderFragment(block.template, itemScope));
                item = prev;
            }
            else {
                item = { key, nodes: renderFragment(block.template, itemScope), scope: itemScope };
            }
            nextMap.set(key, item);
            ordered.push(item);
        });
        for (const [k, oldItem] of prevMap) {
            if (!nextMap.has(k))
                oldItem.nodes.forEach(n => n.parentNode?.removeChild(n));
        }
        let cursor = anchor;
        for (const item of ordered) {
            cursor.after(...item.nodes);
            const last = item.nodes[item.nodes.length - 1];
            if (last)
                cursor = last;
        }
        inst.blockItems[block.index] = nextMap;
        inst.blockNodes[block.index] = ordered.flatMap(x => x.nodes);
    }
}
function readProps(el) {
    const rawProps = el.dataset.mistProps ?? "{}";
    try {
        return JSON.parse(rawProps);
    }
    catch {
        return {};
    }
}
function mountIsland(el) {
    const name = el.dataset.mistIsland;
    if (!name)
        return;
    const entry = registry.get(name);
    if (!entry)
        return;
    if (el.dataset.mistHydrated === "1")
        return;
    el.dataset.mistHydrated = "1";
    const props = readProps(el);
    const state = JSON.parse(JSON.stringify(entry.def.state ?? {}));
    const scope = { ...props, ...state };
    const inst = { def: entry.def, props, state, scope, boundClasses: {}, textNodes: [], blockNodes: {}, blockItems: {} };
    instances.set(el, inst);
    applyInterpolate(el, scope, inst);
    applyVariant(el, entry.def, scope);
    applyBindings(el, inst, scope);
    applyBlocks(el, inst, scope);
    entry.def.mount(el, props, { state, setState: (partial) => setState(el, partial) });
}
/** 父组件把运行时 props 同步给已挂载的子实例（初始透传，非响应式） */
function update(root, partial) {
    const inst = instances.get(root);
    if (!inst)
        return;
    inst.props = { ...inst.props, ...partial };
    inst.scope = { ...inst.props, ...inst.state };
    applyInterpolate(root, inst.scope, inst);
    applyVariant(root, inst.def, inst.props);
    applyBindings(root, inst, inst.scope);
    applyBlocks(root, inst, inst.scope);
}
/** 合并内部状态并按最新作用域重跑文本插值（局部刷新，不重建 DOM）；原地合并保持 state 引用 */
function setState(root, partial) {
    const inst = instances.get(root);
    if (!inst)
        return;
    Object.assign(inst.state, partial);
    inst.scope = { ...inst.props, ...inst.state };
    applyInterpolate(root, inst.scope, inst);
    applyBindings(root, inst, inst.scope);
    applyBlocks(root, inst, inst.scope);
}
function hydrate(root = document) {
    const els = Array.from(root.querySelectorAll("[data-mist-island]"));
    // 文档序子先父后：父 mount 时子实例已注册，父可通过 Mist.update 同步 props 给子
    els.forEach(mountIsland);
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


Mist.island("Board", {
  emits: [],
  state: {"show":true,"items":[{"id":1,"label":"苹果","done":false},{"id":2,"label":"香蕉","done":true},{"id":3,"label":"橙子","done":false}]},
  blocks: [{"index":0,"kind":"if","cond":"show && items.length > 0","template":"<p >列表已展示 · 共 {{items.length}} 项</p>"},{"index":1,"kind":"each","item":"item","list":"items","key":"item.id","template":"<li class=\"item\">{{item.label}}</li>"}],
  baseClass: "mist-button",
  variants: ["primary","ghost","outline"],
  mount(root, props, ctx) {
    const state = ctx.state;
    const emit = (...args) => Mist.emit(root, ...args);
    const setState = (partial) => Mist.setState(root, partial);
function toggle() {
    setState({ show: !state.show });
  }
  function add() {
    setState({ items: [...state.items, { id: Date.now(), label: "新增" + (state.items.length + 1), done: false }] });
  }
  function remove() {
    setState({ items: state.items.slice(0, -1) });
  }
    const __evt_0 = root.matches('[data-mist-evt="0"]') ? root : root.querySelector('[data-mist-evt="0"]');
    if (__evt_0) __evt_0.addEventListener("click", toggle);
    const __evt_1 = root.matches('[data-mist-evt="1"]') ? root : root.querySelector('[data-mist-evt="1"]');
    if (__evt_1) __evt_1.addEventListener("click", add);
    const __evt_2 = root.matches('[data-mist-evt="2"]') ? root : root.querySelector('[data-mist-evt="2"]');
    if (__evt_2) __evt_2.addEventListener("click", remove);
    
  }
});


Mist.island("Button", {
  emits: ["click"],
  bindings: [{"index":0,"attr":"disabled","prop":"disabled"}],
  baseClass: "mist-button",
  variantProp: "variant",
  variants: ["primary","ghost","outline"],
  mount(root, props, ctx) {
    const state = ctx.state;
    const emit = (...args) => Mist.emit(root, ...args);
    const setState = (partial) => Mist.setState(root, partial);
function handleClick() {
    emit("click", { ts: Date.now() });
  }
    const __evt_0 = root.matches('[data-mist-evt="0"]') ? root : root.querySelector('[data-mist-evt="0"]');
    if (__evt_0) __evt_0.addEventListener("click", handleClick);
    
  }
});


Mist.island("Counter", {
  emits: [],
  state: {"count":0,"danger":false,"warn":false},
  bindings: [{"index":0,"attr":"disabled","prop":"count >= 3"},{"index":1,"attr":"class","prop":"","classMap":{"danger":"danger"}}],
  baseClass: "mist-button",
  variants: ["primary","ghost","outline"],
  mount(root, props, ctx) {
    const state = ctx.state;
    const emit = (...args) => Mist.emit(root, ...args);
    const setState = (partial) => Mist.setState(root, partial);
function inc() {
    const next = state.count + 1;
    const warn = next >= 2;
    const over = next >= 3;
    setState({ count: next, danger: over, warn: warn });
  }
    const __evt_0 = root.matches('[data-mist-evt="0"]') ? root : root.querySelector('[data-mist-evt="0"]');
    if (__evt_0) __evt_0.addEventListener("click", inc);
    
  }
});


Mist.island("GreetingCard", {
  emits: ["increment","toggle"],
  state: {"count":0,"opened":false},
  bindings: [{"index":0,"attr":"disabled","prop":"count >= 3"}],
  blocks: [{"index":0,"kind":"if","cond":"opened","template":"<p >已展开 · 点击 {{count}} 次</p>"}],
  baseClass: "mist-tag",
  variantProp: "tone",
  variants: ["blue","green"],
  mount(root, props, ctx) {
    const state = ctx.state;
    const emit = (...args) => Mist.emit(root, ...args);
    const setState = (partial) => Mist.setState(root, partial);
function increment() {
    const next = state.count + 1;
    setState({ count: next });
    emit("increment", { count: next });
  }

  function toggleOpen() {
    setState({ opened: !state.opened });
    emit("toggle", { opened: state.opened });
  }
    const __evt_0 = root.matches('[data-mist-evt="0"]') ? root : root.querySelector('[data-mist-evt="0"]');
    if (__evt_0) __evt_0.addEventListener("click", increment);
    const __evt_1 = root.matches('[data-mist-evt="1"]') ? root : root.querySelector('[data-mist-evt="1"]');
    if (__evt_1) __evt_1.addEventListener("click", toggleOpen);
    const __c_Tag_0 = root.querySelectorAll('[data-mist-island="Tag"]')[0];
    if (__c_Tag_0) Mist.update(__c_Tag_0, { text: props.tagText });
  }
});



Mist.island("Panel", {
  emits: ["child-click"],
  mount(root, props, ctx) {
    const state = ctx.state;
    const emit = (...args) => Mist.emit(root, ...args);
    const setState = (partial) => Mist.setState(root, partial);
function onChildClick(e) {
    console.log("Panel 收到 Button 点击：", e.detail);
    emit("child-click", { ts: e.detail.ts });
  }
    root.addEventListener("mist:click", onChildClick);
    const __c_Button_0 = root.querySelectorAll('[data-mist-island="Button"]')[0];
    if (__c_Button_0) Mist.update(__c_Button_0, { label: props.label });
  }
});
