export interface MistComponentIR {
  meta: MetaBlock;
  style: StyleBlock | null;
  script: string | null;
  template: TemplateNode | null;
  island: boolean;
}

export interface MetaBlock {
  name: string;
  desc?: string;
  props: Record<string, PropDef>;
  state: Record<string, PropDef>;
  emits: string[];
  /** 子组件映射：标签名 -> .mist 相对路径 */
  imports?: Record<string, string>;
}

export interface PropDef {
  type: string;
  defaultValue?: string;
  /** 联合类型成员（type 为 "a" | "b" 时解析填充）；非联合为空 */
  union?: string[];
}

export interface StyleBlock {
  token: string;
  variant?: string;
}

export type TemplateNode = ElementNode | TextNode;

export interface EachDirective {
  item: string;
  list: string;
  key?: string;
}

export interface ElementNode {
  kind: "element";
  tag: string;
  /** 若为子组件引用，记录其在 imports 中的标签名 */
  component?: string;
  /** 条件渲染指令：变量名，静态期按真值决定是否输出 */
  if?: string;
  /** 列表渲染指令：遍历 list，每项以 item 为名进入作用域 */
  each?: EachDirective;
  /** 运行时绑定序号：骨架写入 data-mist-bind，供 runtime 定位元素 */
  bindIndex?: number;
  /** 运行时结构块序号（@if/@each）：骨架锚点写入 data-mist-block，供 runtime 重建 */
  blockIndex?: number;
  /** 事件绑定元素序号：骨架写入 data-mist-evt，供 runtime 定位元素绑定监听 */
  evtIndex?: number;
  attrs: AttrNode[];
  children: TemplateNode[];
}

export interface TextNode {
  kind: "text";
  value: string;
  /** 纯标识符插值变量名 */
  binding?: string;
  /** 含运算符的受限表达式原始内容（不含花括号） */
  expr?: string;
}

export type AttrKind = "static" | "prop" | "event";
export interface AttrNode {
  kind: AttrKind;
  name: string;
  value: string;
}
