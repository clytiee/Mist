<p align="center">
  <img src="./logo.svg" alt="Mist" width="420" />
</p>

<p align="center">
  静态优先 · 孤岛水合 · 设计系统驱动的小型组件编译器
</p>

---

# Mist

Mist 是一个实验性的组件化前端框架：用自定义 `.mist` 单文件组件描述 UI，在**构建期**把组件渲染成纯 HTML，只为需要交互的组件（island）输出浏览器端 JS，再由轻量运行时完成水合。

它默认零 JS、按需激活，思路接近 Astro 的 Islands 架构，但把**设计系统（token / variant）**和**组件契约（props / state / emits）**放进了编译器内部，语法面被刻意收窄——适合作为代码生成工具的目标格式，也适合需要统一设计语言的场景。

> ⚠️ 当前版本 `0.1.0-alpha`，处于原型阶段，API 可能变动，不建议用于生产环境。

## 特性

- **静态优先**：普通组件在编译期展开成 HTML，浏览器端不加载任何 JS。
- **孤岛水合**：标记 `island: true` 才输出 JS，运行时按 `[data-mist-island]` 就地水合。
- **显式组件契约**：`props`（带类型与默认值）、`state`（内部状态）、`emits`（事件）、`imports`（子组件）全部声明在 `meta` 块，编译期校验并生成 `.d.ts`。
- **局部响应式**：island 内通过 `setState()` 合并内部状态，运行时只重跑文本插值与属性绑定，不重建 DOM。
- **设计系统一等公民**：`theme.toml` 定义全局 CSS 变量与可复用的 token / variant，编译成 `base.css` 与 `tokens.css`。
- **模板指令**：插值 `{{ }}`、事件 `@`、属性绑定 `:`、条件 `@if`、列表 `@each`、子组件嵌套与事件透传。
- **零运行时依赖**：浏览器运行时只依赖原生 DOM API，无框架。

## 快速开始

### 环境要求

- Node.js 18+
- pnpm（仓库使用 pnpm workspace）

### 安装与构建

```bash
pnpm install
pnpm build          # 递归构建 mist-core / mist-cli / mist-runtime
```

### 编译组件

CLI 接受单个 `.mist` 文件、多个文件或一个目录（目录会递归扫描所有 `*.mist`）：

```bash
# 用 theme.toml 编译根目录下所有组件，产物写入 dist/
node packages/mist-cli/dist/index.js build . --theme ./theme.toml --out ./dist

# 监听文件变化自动重建
node packages/mist-cli/dist/index.js build . --watch
```

也可用 `--help` 查看全部选项：

```bash
node packages/mist-cli/dist/index.js build --help
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `--theme <path>` | `./theme.toml` | 主题配置文件 |
| `--out <dir>` | `./dist` | 产物输出目录 |
| `--watch` | `false` | 监听源码与主题变化，200ms 防抖重建 |
| `--entry <name>` | 无 | 额外组装指定根组件的单页 `entry-<name>.html` |

### 校验组件

`check` 只做解析与校验，**不写盘、不读主题**，适合在生成代码后先 lint 一遍：

```bash
node packages/mist-cli/dist/index.js check .
node packages/mist-cli/dist/index.js check GreetingCard.mist --json
```

`--json` 输出结构化结果，便于 AI 或脚本消费：

```json
{
  "ok": true,
  "checked": 1,
  "failed": 0,
  "warnings": 0,
  "files": [
    { "file": "GreetingCard.mist", "name": "GreetingCard", "ok": true, "warnings": [] }
  ]
}
```

校验失败时退出码为 `1`，`files` 中对应项带 `error` 字段和组件 `name`。

### 运行测试

```bash
npm test
```

先编译 core 与 CLI，再跑 `tests/` 下的回归测试（Node 内置 `node:test`，零额外依赖）。覆盖块切分边界、自闭合子组件检测、handler 校验、`emit`/`setState` 改写、state 变量误报，以及 `check` 命令的文本与 JSON 输出。

构建会先清空输出目录中的 `.html / .css / .js / .d.ts`，再为每个组件生成：

| 产物 | 内容 |
| --- | --- |
| `<Name>.html` | 静态渲染的 HTML 片段（island 带挂载标记） |
| `<Name>.js` | island 的注册与水合代码（静态组件不输出） |
| `<Name>.d.ts` | props 类型声明与组件函数签名 |
| `base.css` | `theme.toml` 的 `[global.*]` 转成的 `:root` 变量 |
| `tokens.css` | 所有用到的 token / variant 样式（按去重顺序合并） |

### 在页面中使用

引入产物 CSS，放入组件 HTML，然后加载运行时并水合：

```html
<link rel="stylesheet" href="./dist/base.css" />
<link rel="stylesheet" href="./dist/tokens.css" />

<button
  class="mist-button"
  data-mist-island="Button"
  data-mist-props='{"label":"点我试试","variant":"primary","disabled":false}'
>{{ label }}</button>

<script type="module">
  await import("./packages/mist-runtime/dist/index.js");
  await import("./dist/Button.js");
  Mist.hydrate();

  document.querySelector('[data-mist-island="Button"]')
    ?.addEventListener('mist:click', (e) => console.log(e.detail));
</script>
```

仓库根目录的 `demo.html` 是一个可运行的完整示例（按钮、内部状态计数、条件/列表运行时渲染、父子事件透传）。

## `.mist` 语法

一个组件最多包含五个顶层块：

```
meta:      组件契约（必填）
style:     设计系统绑定
script:    island 的事件处理与状态逻辑
template:  HTML 模板（必填）
island:    是否为交互孤岛（true / false）
```

### meta：组件契约

```mist
meta: {
  name: "Button",                 // 必填，大驼峰
  desc: "基础交互按钮",            // 可选
  props: {
    label: string,
    variant: "primary" | "ghost" = "primary",
    disabled: boolean = false
  },
  state: {                        // 可选，仅 island 可用
    count: number = 0
  },
  emits: ["click"],               // 声明可派发的事件
  imports: { Tag: "./Tag.mist" }  // 子组件：标签名 -> 相对路径
}
```

- `props` / `state` 的写法为 `名称: 类型 = 默认值`，类型原样写入 `.d.ts`。`state` 必须提供初始值，且不能与 prop 重名。
- `emits` 用于运行时校验：未声明的事件 `emit()` 会被忽略并给出警告。
- `imports` 声明后，模板中即可用对应标签引用子组件。

### style：设计系统绑定

```mist
style: {
  token: "button",
  variant: bind(variant)   // 可选：把 prop 绑定为 token variant
}
```

`token` 对应 `theme.toml` 中的 `[token.<name>]`。静态组件在编译期拼出 `mist-button--primary` 之类的 variant 类；island 则由运行时切换。

### script：逻辑

仅 `island: true` 的组件可以写 `script`。事件处理函数在其中定义，模板通过 `@event="handler"` 引用。

```mist
script:
  function handleClick() {
    emit("click", { ts: Date.now() });
  }
```

- `emit(name, payload)` 派发 `mist:<name>` 事件，`bubbles: true`，可被父组件或外层监听。
- `setState(partial)` 合并内部状态并触发局部刷新，保持 `state` 对象引用不变。
- 脚本里可直接读写 `state.<key>` 和 `props.<key>`（后者来自 `meta.props`）。

### template：模板

```mist
template:
  <div class="wrap" :class="panelClass">
    <p @if="show">列表已展示 · {{ on ? "开启" : "关闭" }}</p>
    <ul>
      <li @each="item in items" :key="item" class="item">{{ item }}</li>
    </ul>
    <Button :label="{{ label }}" @click="onChildClick" />
  </div>
```

| 语法 | 说明 |
| --- | --- |
| `{{ expr }}` | 文本插值；支持标识符与受限三元表达式 `cond ? a : b` |
| `:attr="prop"` | 属性绑定（静态组件编译期落地，island 运行时落地） |
| `@event="handler"` | 原生 DOM 事件；写在子组件标签上时监听其 `mist:` 事件 |
| `@if="prop"` | 条件渲染；静态组件编译期求值，island 运行时按状态显隐 |
| `@each="item in list"` | 列表渲染；静态组件编译期展开，island 运行时按状态重建；配合 `:key` 指定键 |
| `class="..."` | 静态类，与 token 类合并输出 |

> 说明：island 中的 `@if` / `@each` 由运行时按作用域重建节点。当前为全量重建（未做 key 级复用），列表项内暂不支持属性/class 绑定、事件与子组件水合。

### island：交互开关

```mist
island: true
```

- `false` / 省略：静态组件，构建期展开为纯 HTML，无 JS 产物。
- `true`：输出水合 JS，标记 `data-mist-island` / `data-mist-props`，由运行时激活。

## 运行时 API

加载 `packages/mist-runtime/dist/index.js` 后，全局对象 `window.Mist` 提供：

| API | 说明 |
| --- | --- |
| `island(name, def)` | 注册组件定义（由生成的 `<Name>.js` 调用） |
| `hydrate(root?)` | 水合根节点下所有 island，默认 `document` |
| `emit(el, name, payload?)` | 派发 `mist:<name>` 事件（编译后的脚本中调用） |
| `setState(root, partial)` | 合并内部状态并局部刷新（编译后的脚本中调用） |
| `update(root, partial)` | 合并外部 props 并刷新；用于父组件向子组件透传，非响应式 |

水合顺序按文档顺序（子先父后），便于父组件在 `mount` 时通过 `Mist.update` 同步 props 给已挂载的子实例。事件以 `mist:<name>` 形式冒泡，可在任意祖先节点监听。

## 主题系统

`theme.toml` 分两部分：

```toml
[global.color]
primary = "#2563eb"
danger  = "#dc2626"

[token.button]
baseClass = "mist-button"

[token.button.common]
padding = "8px 16px"
border-radius = "6px"

[token.button.variant.primary]
background = "var(--color-primary)"
color = "#ffffff"

[token.button.variant.ghost]
background = "transparent"
color = "var(--color-primary)"
```

- `[global.<group>]` → `:root` 下的 `--<group>-<key>` 变量，写入 `base.css`。
- `[token.<name>]` → `.baseClass` 与 `.baseClass--<variant>` 类，所有用到的 token 汇总进 `tokens.css`。

## 项目结构

```
Mist/
├── *.mist                    # 示例组件
├── theme.toml                # 主题定义
├── demo.html                 # 可在浏览器打开的演示页
├── packages/
│   ├── mist-core/            # 编译器：解析 → IR → 校验 → 代码生成
│   │   └── src/{parser,ir,validator,generator,index}.ts
│   ├── mist-cli/             # CLI：mist build [--theme] [--out] [--watch]
│   └── mist-runtime/         # 浏览器运行时：hydrate / emit / setState / update
└── dist/                     # 编译产物（运行 build 后生成）
```

## 当前状态与限制

Mist 仍在快速迭代，以下能力尚未实现或有限支持：

- island 的 `@if` / `@each` 已支持运行时显隐与列表重建，但为全量重建、未做 key 复用；列表项内暂不支持绑定、事件与子组件水合。
- 模板插值只支持标识符与简单三元表达式，不支持任意 JS 表达式；片段内的成员访问/嵌套表达式未做运行时求值。
- `Mist.update` 是初始 props 透传，不构成响应式依赖；`setState` 只刷新插值与绑定，不重建 DOM。
- CSS 为全局 token 类，无组件级作用域隔离。
- 没有路由、内容集合、打包器、source map、增量编译或 HMR。
- 无测试套件，文档与 API 尚不稳定。

## 设计初衷

Mist 不试图成为通用框架。它把自由度刻意收窄——固定的块结构、显式的组件契约、受限的模板语法、编译期可校验的产物——让"设计意图 → 网页"的链路变得确定且可机器验证。这使它适合作为代码生成工具的目标语言，也适合需要把设计系统约束写进编译流程的团队。

## License

待定。
