import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "packages/mist-cli/dist/index.js");

function run(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf-8" });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("mist check: 合法组件通过且不写盘", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mist-check-"));
  const file = path.join(tmp, "Ok.mist");
  fs.writeFileSync(file, `meta: { name: "Ok", props: {}, state: {}, emits: [] }
template:
  <div>hello</div>
island: false
`);
  try {
    const r = run(["check", tmp]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Check done: 1 passed, 0 failed/);
    assert.deepEqual(fs.readdirSync(tmp), ["Ok.mist"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mist check: 非法组件返回非零并给出定位", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mist-check-"));
  const file = path.join(tmp, "Bad.mist");
  fs.writeFileSync(file, `meta: { name: "Bad", props: {}, state: {}, emits: [] }
script:
  function other() {}
template:
  <div><button @click="missing">go</button></div>
island: true
`);
  try {
    const r = run(["check", tmp]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAIL/);
    assert.match(r.stderr, /handler missing/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mist check --json: 输出机器可读结果", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mist-check-"));
  fs.writeFileSync(path.join(tmp, "Ok.mist"), `meta: { name: "Ok", props: {}, state: {}, emits: [] }
template:
  <div>hello</div>
island: false
`);
  fs.writeFileSync(path.join(tmp, "Bad.mist"), `meta: { name: "Bad", props: {}, state: {}, emits: [] }
script:
  function other() {}
template:
  <div><button @click="missing">go</button></div>
island: true
`);
  try {
    const r = run(["check", tmp, "--json"]);
    assert.equal(r.status, 1);
    const result = JSON.parse(r.stdout);
    assert.equal(result.ok, false);
    assert.equal(result.checked, 2);
    assert.equal(result.failed, 1);
    assert.equal(result.files.length, 2);
    const bad = result.files.find(f => f.name === "Bad");
    assert.equal(bad.ok, false);
    assert.match(bad.error, /handler missing/);
    assert.equal(result.files.find(f => f.name === "Ok").ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mist check --json: 全部合法时 ok 为 true", () => {
  const r = run(["check", "Card.mist", "--json"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.ok, true);
  assert.equal(result.failed, 0);
  assert.equal(result.files[0].name, "Card");
});
