/**
 * 把 fetch-all.mjs 的抓取结果打包成离线版数据，并产出四个文件：
 *
 *   offline/data/bundle.js      内嵌进单文件版/多文件版，<script> 直接加载
 *   offline/data/latest.json    远端同步用的完整数据（meta + courses）
 *   offline/data/nav-lite.json  只在课程目录变化时才拉，平时不下载
 *   offline/data/version.json   几十字节的版本探针，用来判断要不要往下拉
 *
 * 合并规则（增量抓取的关键）：
 *   这轮抓到的页面，结果说了算；这轮没抓到的页面，沿用上一版 bundle 里的数据。
 *   否则分片抓取会把没抓到的课程全当成“已经被删了”。
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/lib/config.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(root, "offline", ".cache");
const outDir = join(root, "offline", "data");
const bundlePath = join(outDir, "bundle.js");

if (!existsSync(cacheDir)) {
  console.error("缓存目录不存在，请先运行 fetch-all.mjs。");
  process.exit(1);
}

const navRaw = JSON.parse(await readFile(join(root, "public", "data", "nav.json"), "utf8"));
const nav = navRaw.data;

/* -------------------------------------------------------------- 精简字段 */

function slimResource(r) {
  // line 只用于本地调试定位，离线版不需要，去掉能省不少体积。
  return {
    title: r.title,
    url: r.url,
    type: r.type,
    key: r.key,
    section: r.section,
    heading: r.heading,
    group: r.group,
    meta: r.meta,
    contributors: r.contributors,
  };
}

function slimDoc(doc) {
  return {
    path: doc.path,
    title: doc.title,
    updated: doc.updated,
    placeholder: doc.placeholder,
    hasContent: doc.hasContent,
    headings: doc.headings,
    resources: doc.resources.map(slimResource),
    externals: doc.externals.map(slimResource),
    stats: doc.stats,
    officialUrl: doc.officialUrl,
    uploadFormUrl: doc.uploadFormUrl,
  };
}

/* ------------------------------------------------------- 读取上一版数据 */

/*
 * 从上一版 bundle.js 里把 courses 抠出来。
 * bundle.js 是 `window.OL={...};` 形式，用最小化的沙箱跑一遍即可，不引第三方解析器。
 */
async function loadPrevious() {
  if (!existsSync(bundlePath)) return { courses: {}, meta: null };
  try {
    const source = await readFile(bundlePath, "utf8");
    const sandbox = {};
    new Function("window", source)(sandbox);
    const data = sandbox.OL;
    if (!data || !data.courses) return { courses: {}, meta: null };
    return { courses: data.courses, meta: data.meta || null };
  } catch (error) {
    console.warn(`上一版 bundle.js 读取失败，本次按全量处理：${error.message}`);
    return { courses: {}, meta: null };
  }
}

const previous = await loadPrevious();
const courses = { ...previous.courses };

/* ------------------------------------------------------------------ 合并 */

const files = (await readdir(cacheDir)).filter((f) => f.endsWith(".json") && f !== "manifest.json");
let updated = 0;
let removed = 0;
let unchanged = 0;
let failed = 0;

for (const file of files) {
  let doc;
  try {
    doc = JSON.parse(await readFile(join(cacheDir, file), "utf8"));
  } catch {
    failed += 1;
    continue;
  }
  if (!doc.path) continue;

  const status = doc.__status || "ok";

  if (status === "ok") {
    if (doc.hasContent) {
      const slim = slimDoc(doc);
      const before = JSON.stringify(courses[doc.path] || null);
      courses[doc.path] = slim;
      if (before === JSON.stringify(slim)) unchanged += 1;
      else updated += 1;
    } else if (courses[doc.path]) {
      // 页面从“有内容”变回空占位，说明源站撤掉了资源。
      delete courses[doc.path];
      removed += 1;
    }
  } else if (status === "missing") {
    if (courses[doc.path]) {
      delete courses[doc.path];
      removed += 1;
    }
  } else {
    // 网络错误不删数据：这只说明这次没抓成，不代表源站删了。
    failed += 1;
  }
}

const withContent = Object.keys(courses).length;
const empty = Math.max(0, nav.count - withContent);

/* ---------------------------------------------------------------- meta */

const generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

const meta = {
  generatedAt,
  navGeneratedAt: nav.generatedAt,
  totalPages: nav.count,
  withContent,
  empty,
  failed,
  version: "3.1.0",
  mode: "offline",
};

const config = (() => {
  const base = CONFIG.site.baseUrl.replace(/\/+$/, "");
  return {
    siteBaseUrl: CONFIG.site.baseUrl,
    apiBaseUrl: CONFIG.site.apiBaseUrl,
    navIndexPath: CONFIG.site.navIndexPath,
    docMirrorTemplate: CONFIG.site.docMirrorTemplate,
    allowedSections: [...CONFIG.site.allowedSections],
    uploadFormUrl: base + CONFIG.site.uploadFormPath,
    downloadLinkPatterns: [...CONFIG.rules.downloadLinkPatterns],
    fileKeyPattern: CONFIG.rules.fileKeyPattern,
    tlsMode: "离线快照",
    downloadMode: "browser",
    newTab: true,
    showFirstRunTip: true,
    cacheTtlSeconds: null,
    requestDelayMs: null,
    version: "3.1.0",
    officialBase: base,
    runtime: "offline",
    syncMirrors: CONFIG.sync.mirrors || [],
    syncIntervalHours: CONFIG.sync.intervalHours || 6,
    syncTimeoutMs: CONFIG.sync.timeoutMs,
  };
})();

/* -------------------------------------------------------------- 四个产物 */

await mkdir(outDir, { recursive: true });

const bundle = {
  meta,
  nav: {
    sections: nav.sections,
    items: nav.items,
    count: nav.count,
    generatedAt: nav.generatedAt,
  },
  config,
  courses,
};

const payload = `window.OL=${JSON.stringify(bundle)};`;
await writeFile(join(outDir, "bundle.js"), payload, "utf8");

const mirror = { meta: { ...meta, mode: "mirror" }, courses };
const mirrorJson = JSON.stringify(mirror);
await writeFile(join(outDir, "latest.json"), mirrorJson, "utf8");

const navLite = {
  generatedAt: nav.generatedAt,
  count: nav.count,
  sections: nav.sections,
  items: nav.items,
};
const navLiteJson = JSON.stringify(navLite);
await writeFile(join(outDir, "nav-lite.json"), navLiteJson, "utf8");

const versionInfo = {
  generatedAt,
  navGeneratedAt: nav.generatedAt,
  withContent,
  totalPages: nav.count,
  version: meta.version,
};
const versionJson = JSON.stringify(versionInfo, null, 0);
await writeFile(join(outDir, "version.json"), versionJson, "utf8");

/* ---------------------------------------------------------------- 报告 */

const mb = (n) => (Buffer.byteLength(n, "utf8") / 1048576).toFixed(2) + " MB";
const kb = (n) => (Buffer.byteLength(n, "utf8") / 1024).toFixed(0) + " KB";

console.log(`本轮抓取 ${files.length} 页：内容更新 ${updated}，无变化 ${unchanged}，撤下 ${removed}，失败 ${failed}`);
console.log(`当前收录 ${withContent} 门有资源课程 / 全站 ${nav.count} 个页面`);
console.log(`  bundle.js     ${mb(payload)}   内嵌用`);
console.log(`  latest.json   ${mb(mirrorJson)}   同步用（仅数据变化时下载）`);
console.log(`  nav-lite.json ${mb(navLiteJson)}   同步用（仅目录变化时下载）`);
console.log(`  version.json  ${kb(versionJson)}   版本探针（每次都读）`);
