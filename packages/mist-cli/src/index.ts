#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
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
  /** 骨架 HTML 片段（含 data-mist-island 标记与初始 props），供整页组装注入 */
  markup: string;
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
    // HTML 片段无 <meta charset>，单独双击打开时浏览器/编辑器可能按本地 ANSI 解码；加 UTF-8 BOM 让其识别编码
    const body = suffix === "html" ? "\uFEFF" + content : content;
    fs.writeFileSync(outPath, body, "utf-8");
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
    markup: artifacts.html,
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

/** 收集根组件递归闭包内的全部 island 子组件名 */
function closureIslands(rootName: string, byName: Map<string, ManifestEntry>): Set<string> {
  const acc = new Set<string>();
  const dfs = (name: string): void => {
    const e = byName.get(name);
    if (!e || !e.island || acc.has(name)) return;
    acc.add(name);
    e.children.forEach(dfs);
  };
  dfs(rootName);
  return acc;
}

/** 定位 runtime 编译产物源码路径 */
function runtimeSourcePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../mist-runtime/dist/index.js");
}

/** 把运行时产物拷进输出目录，供单文件调试与旧页引用 */
function copyRuntime(absOut: string): void {
  const src = runtimeSourcePath();
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(absOut, "runtime.js"));
    console.log("[Mist] Wrote runtime.js");
  } else {
    console.warn("[Mist Warn] 未找到 mist-runtime 产物，组装页将无法水合");
  }
}

/** 剥离 ESM export 关键字：合并进单文件后同作用域互调，无需导出 */
function stripExports(js: string): string {
  return js.replace(/^export\s+/gm, "");
}

/** 剥离 island 顶部对子组件的相对 import：同 bundle 内已按拓扑序注册 */
function stripChildImports(js: string): string {
  return js.replace(/^\s*import\s+["']\.\/[^"']+["'];\s*$/gm, "");
}

/**
 * 把 runtime 与指定 island 按拓扑序合并为 bundle 内容（不写盘）。
 * 本轮为零依赖文本拼接；预留打包器（esbuild 等）替换点：后续可在此改为正经 ESM 打包与压缩。
 * runtime 产物缺失时返回 null。
 */
function buildBundleContent(islandNames: string[], absOut: string): string | null {
  const src = runtimeSourcePath();
  if (!fs.existsSync(src)) {
    console.warn("[Mist Warn] 未找到 mist-runtime 产物，跳过 bundle 打包");
    return null;
  }
  const parts: string[] = [stripExports(fs.readFileSync(src, "utf-8"))];
  for (const name of islandNames) {
    const islandJs = path.join(absOut, `${name}.js`);
    if (fs.existsSync(islandJs)) {
      parts.push(stripChildImports(fs.readFileSync(islandJs, "utf-8")));
    }
  }
  return parts.join("\n\n");
}

/** 内容短哈希：sha1 前 8 位 */
function shortHash(content: string): string {
  return crypto.createHash("sha1").update(content, "utf8").digest("hex").slice(0, 8);
}

/** 对产物内容算指纹并写入 <base>.<hash><ext>，登记原名→指纹名映射；空内容跳过 */
function fingerprintAsset(
  original: string,
  content: string | null,
  absOut: string,
  assets: Record<string, string>
): void {
  if (content == null || content === "") return;
  const ext = path.extname(original);
  const base = path.basename(original, ext);
  const hashed = `${base}.${shortHash(content)}${ext}`;
  fs.writeFileSync(path.join(absOut, hashed), content, "utf-8");
  assets[original] = hashed;
  console.log(`[Mist] Wrote ${hashed}`);
}

/** 组装整页 HTML：引公共 CSS，单 bundle 引入 runtime 与 island 注册，注入骨架后水合；资源按指纹映射引用 */
function assembleHtml(
  title: string,
  roots: ManifestEntry[],
  bundleFile: string,
  assets: Record<string, string>
): string {
  const sections = roots
    .map(e => `  <section class="mist-root" data-mist-root="${e.name}">\n${e.markup}\n  </section>`)
    .join("\n");
  const baseCss = assets["base.css"] ?? "base.css";
  const tokensCss = assets["tokens.css"] ?? "tokens.css";
  const jsFile = assets[bundleFile] ?? bundleFile;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<link rel="stylesheet" href="./${baseCss}" />
<link rel="stylesheet" href="./${tokensCss}" />
</head>
<body>
${sections}
<script type="module">
    await import("./${jsFile}");
    Mist.hydrate();
</script>
</body>
</html>
`;
}

function buildAll(inputs: string[], themePath: string, absOut: string, entryName?: string): number {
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

  // 全局变量公共 base.css（内容暂存，指纹步骤统一写盘）
  const varsCss = generateGlobalVars(theme as Parameters<typeof generateGlobalVars>[0]);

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

  // token 样式按去重后的顺序合并为一份公共 tokens.css（内容暂存，指纹步骤统一写盘）
  const tokenCss = tokenOrder
    .map(t => generateTokenCss(t, theme as Parameters<typeof generateTokenCss>[1]))
    .filter(Boolean)
    .join("\n\n");

  // island 拓扑顺序：子先父后，供 bundle 拼接与 manifest 记录
  const order = topoOrder(entries);

  // 指纹资源：入口 bundle 与公共 CSS 打内容哈希；原名→指纹名映射供 HTML 与 manifest 引用
  const assets: Record<string, string> = {};
  fingerprintAsset("base.css", varsCss || null, absOut, assets);
  fingerprintAsset("tokens.css", tokenCss || null, absOut, assets);
  const bundleContent = buildBundleContent(order, absOut);
  fingerprintAsset("bundle.js", bundleContent, absOut, assets);

  // 组件清单：各组件产物路径 + island 子组件依赖 + 拓扑顺序 + 指纹资源映射（entry 指纹后统一写盘）
  const manifest = {
    components: entries,
    order,
    assets
  };

  // 组装整页：runtime 拷入产物目录（不打指纹，仅供调试）；默认平铺预览页；--entry 另出单根页
  copyRuntime(absOut);
  const byName = new Map(entries.map(e => [e.name, e]));
  fs.writeFileSync(
    path.join(absOut, "index.html"),
    assembleHtml("Mist Preview", entries, "bundle.js", assets),
    "utf-8"
  );
  console.log("[Mist] Wrote index.html");

  if (entryName) {
    const root = byName.get(entryName);
    if (!root) {
      console.error(`[Mist] entry 组件 "${entryName}" 未找到`);
      failed++;
    } else {
      const closure = closureIslands(entryName, byName);
      const entryOrder = order.filter(n => closure.has(n));
      const entryBundle = `bundle-${entryName}.js`;
      const entryBundleContent = buildBundleContent(entryOrder, absOut);
      fingerprintAsset(entryBundle, entryBundleContent, absOut, assets);
      fs.writeFileSync(
        path.join(absOut, `entry-${entryName}.html`),
        assembleHtml(`Mist · ${entryName}`, [root], entryBundle, assets),
        "utf-8"
      );
      console.log(`[Mist] Wrote entry-${entryName}.html`);
    }
  }

  fs.writeFileSync(path.join(absOut, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");
  console.log("[Mist] Wrote manifest.json");

  for (const w of allWarnings) console.warn(w);

  if (failed > 0) {
    console.error(`[Mist] Build finished with ${failed} failure(s)`);
    return 1;
  }
  console.log(`[Mist] Build done ✅ (${files.length} component(s))`);
  return 0;
}

interface CheckResult {
  file: string;
  name?: string;
  ok: boolean;
  warnings: string[];
  error?: string;
}

/** 只做解析与校验，不写盘、不读主题；--json 时输出结构化结果供机器消费 */
function checkAll(inputs: string[], json: boolean): number {
  const files = resolveInputs(inputs);
  const results: CheckResult[] = [];
  let failed = 0;
  let warningCount = 0;

  for (const file of files) {
    const rel = path.relative(process.cwd(), file) || file;
    let name: string | undefined;
    try {
      // parse 成功即记录组件名：校验失败时结果里仍有 name，方便机器定位
      const ir = parseMist(fs.readFileSync(file, "utf-8"));
      name = ir.meta.name;
      validateIR(ir);
      const warnings = collectWarnings(ir);
      warningCount += warnings.length;
      results.push({ file: rel, name, ok: true, warnings });
      if (!json) {
        console.log(`[Mist] OK ${rel}${warnings.length ? ` (${warnings.length} warning(s))` : ""}`);
        warnings.forEach(w => console.warn(w));
      }
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      results.push({ file: rel, name, ok: false, warnings: [], error: message });
      if (!json) console.error(`[Mist] FAIL ${rel}: ${message}`);
    }
  }

  if (json) {
    console.log(JSON.stringify({
      ok: failed === 0,
      checked: files.length,
      failed,
      warnings: warningCount,
      files: results
    }, null, 2));
  } else {
    console.log(`[Mist] Check done: ${files.length - failed} passed, ${failed} failed, ${warningCount} warning(s)`);
  }
  return failed > 0 ? 1 : 0;
}

function watch(inputs: string[], themePath: string, absOut: string, entryName?: string): void {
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
      buildAll(inputs, themePath, absOut, entryName);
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
  .option("--entry <name>", "只组装指定根组件的单页（其余组件仍参与编译）")
  .action((inputs: string[], opts: { theme: string; out: string; watch: boolean; entry?: string }) => {
    const absTheme = path.resolve(opts.theme);
    const absOut = path.resolve(opts.out);

    if (!fs.existsSync(absTheme)) {
      console.error(`[Mist] Theme not found: ${absTheme}`);
      process.exit(1);
    }

    if (opts.watch) {
      watch(inputs, absTheme, absOut, opts.entry);
    } else {
      const code = buildAll(inputs, absTheme, absOut, opts.entry);
      process.exit(code);
    }
  });

program
  .command("check")
  .description("Validate .mist files without writing any output")
  .argument("<inputs...>", "path to .mist file(s) or a directory")
  .option("--json", "emit machine-readable JSON result", false)
  .action((inputs: string[], opts: { json: boolean }) => {
    process.exit(checkAll(inputs, opts.json));
  });

program.parse();
