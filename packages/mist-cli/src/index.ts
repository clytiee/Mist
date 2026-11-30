#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  parseMist,
  validateIR,
  collectWarnings,
  generateAll,
  generateGlobalVars,
  generateTokenCss,
  collectTokens,
  collectIslandChildren
} from "@mist/core";
import { parse as parseToml } from "toml";
import { Command } from "commander";

/** 递归收集目录下所有 *.mist 文件 */
function scanDir(dir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      scanDir(full, out);
    } else if (e.isFile() && e.name.endsWith(".mist")) {
      out.push(full);
    }
  }
}

/** 把输入路径展开为具体的 .mist 文件列表；目录递归扫描所有子目录 */
function resolveInputs(inputs: string[]): string[] {
  const files: string[] = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    if (!fs.existsSync(abs)) {
      console.error(`[Mist] File not found: ${abs}`);
      process.exit(1);
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      scanDir(abs, files);
    } else {
      files.push(abs);
    }
  }
  return files;
}

interface ManifestEntry {
  name: string;
  island: boolean;
  html: string;
  js?: string;
  /** 依赖的 island 子组件名（递归去重），父挂载前需先注册 */
  children: string[];
}

function buildOne(filePath: string, theme: unknown, absOut: string): { warnings: string[]; tokens: string[]; entry: ManifestEntry } {
  const source = fs.readFileSync(filePath, "utf-8");
  const ir = parseMist(source);
  validateIR(ir);
  const warnings = collectWarnings(ir);
  const tokens = collectTokens(ir, path.dirname(filePath));

  const artifacts = generateAll(ir, theme as Parameters<typeof generateAll>[1], path.dirname(filePath));

  const baseName = path.basename(filePath, ".mist");
  const write = (suffix: string, content: string) => {
    if (!content) return;
    const outPath = path.join(absOut, `${baseName}.${suffix}`);
    fs.writeFileSync(outPath, content, "utf-8");
    console.log(`[Mist] Wrote ${outPath}`);
  };

  // token 样式统一汇总到公共 tokens.css，组件自身不再重复输出 CSS
  write("html", artifacts.html);
  write("js", artifacts.js);
  write("d.ts", artifacts.dts);

  const entry: ManifestEntry = {
    name: ir.meta.name,
    island: ir.island,
    html: `${baseName}.html`,
    js: ir.island ? `${baseName}.js` : undefined,
    children: collectIslandChildren(ir, path.dirname(filePath))
  };

  return { warnings, tokens, entry };
}

/** island 组件 import 拓扑顺序：子先父后，保证子注册先于父挂载 */
function topoOrder(entries: ManifestEntry[]): string[] {
  const byName = new Map(entries.filter(e => e.island).map(e => [e.name, e]));
  const visited = new Set<string>();
  const order: string[] = [];
  const dfs = (name: string): void => {
    if (visited.has(name)) return;
    visited.add(name);
    byName.get(name)?.children.forEach(dfs);
    order.push(name);
  };
  byName.forEach((_, name) => dfs(name));
  return order;
}

function buildAll(inputs: string[], themePath: string, absOut: string): number {
  const themeRaw = fs.readFileSync(themePath, "utf-8");
  const theme = parseToml(themeRaw);

  const files = resolveInputs(inputs);
  if (files.length === 0) {
    console.error("[Mist] No .mist files found");
    return 1;
  }

  if (!fs.existsSync(absOut)) fs.mkdirSync(absOut, { recursive: true });

  // 清理上一轮产物，避免已删除/重命名组件的旧文件残留
  for (const f of fs.readdirSync(absOut)) {
    if (/\.(html|css|js|d\.ts)$/.test(f)) fs.rmSync(path.join(absOut, f));
  }

  // 全局变量单独输出公共 base.css
  const varsCss = generateGlobalVars(theme as Parameters<typeof generateGlobalVars>[0]);
  if (varsCss) {
    fs.writeFileSync(path.join(absOut, "base.css"), varsCss, "utf-8");
    console.log("[Mist] Wrote base.css");
  }

  let failed = 0;
  const allWarnings: string[] = [];
  const tokenOrder: string[] = [];
  const tokenSet = new Set<string>();
  const entries: ManifestEntry[] = [];

  for (const file of files) {
    try {
      const { warnings, tokens, entry } = buildOne(file, theme, absOut);
      allWarnings.push(...warnings);
      entries.push(entry);
      for (const t of tokens) {
        if (!tokenSet.has(t)) {
          tokenSet.add(t);
          tokenOrder.push(t);
        }
      }
    } catch (err) {
      failed++;
      console.error(`[Mist] Failed ${path.basename(file)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 组件清单：各组件产物路径 + island 子组件依赖 + 子先父后的引入拓扑顺序
  const manifest = {
    components: entries,
    order: topoOrder(entries)
  };
  fs.writeFileSync(path.join(absOut, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");
  console.log("[Mist] Wrote manifest.json");

  // token 样式按去重后的顺序合并为一份公共 tokens.css
  const tokenCss = tokenOrder
    .map(t => generateTokenCss(t, theme as Parameters<typeof generateTokenCss>[1]))
    .filter(Boolean)
    .join("\n\n");
  if (tokenCss) {
    fs.writeFileSync(path.join(absOut, "tokens.css"), tokenCss, "utf-8");
    console.log("[Mist] Wrote tokens.css");
  }

  for (const w of allWarnings) console.warn(w);

  if (failed > 0) {
    console.error(`[Mist] Build finished with ${failed} failure(s)`);
    return 1;
  }
  console.log(`[Mist] Build done ✅ (${files.length} component(s))`);
  return 0;
}

function watch(inputs: string[], themePath: string, absOut: string): void {
  // 收集需要监听的目录：各输入文件父目录 + theme 父目录
  const dirs = new Set<string>();
  for (const input of inputs) {
    const abs = path.resolve(input);
    dirs.add(fs.statSync(abs).isDirectory() ? abs : path.dirname(abs));
  }
  dirs.add(path.dirname(path.resolve(themePath)));

  const isRelevant = (filename: string | null): boolean => {
    if (!filename) return false;
    return filename.endsWith(".mist") || path.basename(themePath) === filename;
  };

  let timer: NodeJS.Timeout | undefined;
  const scheduleRebuild = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      console.log("\n[Mist] Change detected, rebuilding…");
      buildAll(inputs, themePath, absOut);
    }, 200);
  };

  for (const dir of dirs) {
    fs.watch(dir, { recursive: true }, (_, filename) => {
      if (isRelevant(filename ?? null)) scheduleRebuild();
    });
  }

  console.log(`[Mist] Watching ${dirs.size} director(y/ies) for changes…`);
  buildAll(inputs, themePath, absOut);
}

const program = new Command();

program
  .name("mist")
  .version("0.1.0-alpha")
  .command("build")
  .description("Build mist components (file, files, or directory)")
  .argument("<inputs...>", "path to .mist file(s) or a directory")
  .option("--theme <themePath>", "path to theme.toml", "./theme.toml")
  .option("--out <outDir>", "output directory", "./dist")
  .option("--watch", "watch source and theme for changes", false)
  .action((inputs: string[], opts: { theme: string; out: string; watch: boolean }) => {
    const absTheme = path.resolve(opts.theme);
    const absOut = path.resolve(opts.out);

    if (!fs.existsSync(absTheme)) {
      console.error(`[Mist] Theme not found: ${absTheme}`);
      process.exit(1);
    }

    if (opts.watch) {
      watch(inputs, absTheme, absOut);
    } else {
      const code = buildAll(inputs, absTheme, absOut);
      process.exit(code);
    }
  });

program.parse();
