import test from "node:test";
import assert from "node:assert/strict";
import { parseMist, splitBlocks } from "../packages/mist-core/dist/parser.js";
import { validateIR, collectWarnings } from "../packages/mist-core/dist/validator.js";
import { generateIslandJs } from "../packages/mist-core/dist/generator.js";

const theme = { token: {} };

function component({ script = "", template = "<div>ok</div>", extraMeta = "" } = {}) {
  return `meta: { name: "Test", props: {}, state: {}, emits: ["go"]${extraMeta} }
script:
${script}
template:
  ${template}
island: true`;
}

test("splitBlocks: 脚本文案里的块名不误切", () => {
  const src = component({ script: '  function f() { const s = "template: 不该被切"; return s; }' });
  const blocks = splitBlocks(src);
  assert.match(blocks.script, /template: 不该被切/);
  assert.match(blocks.template, /<div>ok<\/div>/);
  assert.doesNotMatch(blocks.script, /<div>ok<\/div>/);
});

test("splitBlocks: 缩进的伪块名不误切", () => {
  const src = component({ script: "  function f() { return 1; }\n  template: 注释文本" });
  const blocks = splitBlocks(src);
  assert.match(blocks.script, /function f\(\)/);
  assert.match(blocks.script, /template: 注释文本/);
  assert.match(blocks.template, /<div>ok<\/div>/);
});

test("splitBlocks: 顶格块名正常切分", () => {
  const src = component({ script: "  function f() { return 1; }" });
  const blocks = splitBlocks(src);
  assert.match(blocks.script, /function f\(\)/);
  assert.match(blocks.template, /<div>ok<\/div>/);
  assert.doesNotMatch(blocks.script, /<div>ok<\/div>/);
});

test("self-closing: imports 组件写成 <Tag /> 时明确报错", () => {
  const src = `meta: { name: "Test", props: {}, state: {}, emits: [], imports: { Tag: "./Tag.mist" } }
template:
  <div><Tag /><button>后面</button></div>
island: false`;
  assert.throws(() => parseMist(src), /不能自闭合/);
});

test("self-closing: 完整闭合的子组件正常解析", () => {
  const src = `meta: { name: "Test", props: {}, state: {}, emits: [], imports: { Tag: "./Tag.mist" } }
template:
  <div><Tag></Tag><button>后面</button></div>
island: false`;
  const ir = parseMist(src);
  assert.equal(ir.template.children.length, 2);
});

test("validator: 相似函数名不再被当成已定义 handler", () => {
  const src = component({
    script: "  function clickableExtra() {}",
    template: '<div><button @click="click">go</button></div>'
  });
  assert.throws(() => validateIR(parseMist(src)), /handler click，script 未定义/);
});

test("validator: 正确定义的 handler 通过", () => {
  const src = component({
    script: '  function click() { emit("go", {}); }',
    template: '<div><button @click="click">go</button></div>'
  });
  assert.doesNotThrow(() => validateIR(parseMist(src)));
});

test("validator: state 变量不误报未声明", () => {
  const src = `meta: { name: "Test", props: {}, state: { n: number = 0 }, emits: [] }
script:
  function inc() { setState({ n: 1 }); }
template:
  <div><p @if="n > 0">hi</p><button @click="inc">go</button></div>
island: true`;
  const ir = parseMist(src);
  validateIR(ir);
  assert.equal(collectWarnings(ir).filter(w => w.includes('"n"')).length, 0);
});

const trickyScript = `  function click() {
    const s = "emit( setState(";
    // emit( 这是注释
    obj.emit("not-ours");
    obj.setState({});
    emit("go", { s });
    setState({ n: 1 });
  }`;

test("generator: 字符串、注释、对象方法里的 emit/setState 不被改写", () => {
  const src = component({
    script: trickyScript,
    template: '<div><button @click="click">go</button></div>'
  });
  const code = generateIslandJs(parseMist(src), theme, ".");
  assert.match(code, /"emit\( setState\("/);
  assert.match(code, /\/\/ emit\( 这是注释/);
  assert.match(code, /obj\.emit\("not-ours"\)/);
  assert.match(code, /obj\.setState\(\{\}\)/);
  assert.doesNotMatch(code, /obj\.Mist\.emit/);
  assert.doesNotMatch(code, /obj\.Mist\.setState/);
});

test("generator: 注入 emit/setState 局部别名，真实调用保持原样", () => {
  const src = component({
    script: trickyScript,
    template: '<div><button @click="click">go</button></div>'
  });
  const code = generateIslandJs(parseMist(src), theme, ".");
  assert.match(code, /const emit = \(\.\.\.args\) => Mist\.emit\(root, \.\.\.args\)/);
  assert.match(code, /const setState = \(partial\) => Mist\.setState\(root, partial\)/);
  assert.match(code, /emit\("go", \{ s \}\);/);
  assert.match(code, /setState\(\{ n: 1 \}\);/);
});
