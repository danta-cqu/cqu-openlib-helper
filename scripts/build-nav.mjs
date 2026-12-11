/**
 * 构建脚本：抓取站点导航索引，拍平成前端需要的结构，写入 public/data/nav.json。
 *
 * 为什么放在构建阶段而不是运行时：
 * 索引约 540 KB、4800 多条，运行时拍平会吃掉 Cloudflare 免费版的 CPU 配额；
 * 预先构建后，Worker 只是把文件原样返回，零解析、零上游请求。
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/lib/config.js";
import { flattenNav } from "../src/lib/parse.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const outFile = join(root, "public", "data", "nav.json");

const url = CONFIG.site.baseUrl.replace(/\/+$/, "") + CONFIG.site.navIndexPath;

async function main() {
  console.log(`抓取 ${url} ...`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);

  let response;
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": CONFIG.network.userAgent,
        Accept: "application/json",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`导航索引请求失败：HTTP ${response.status}`);
  }

  const text = await response.text();
  console.log(`收到 ${(Buffer.byteLength(text, "utf8") / 1024).toFixed(0)} KB`);

  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`导航索引不是合法 JSON：${error.message}`);
  }

  const flat = flattenNav(raw);
  if (flat.items.length < 1000) {
    throw new Error(
      `只解析出 ${flat.items.length} 个条目，明显少于预期（应约 4800 条），` +
        "站点结构可能已变化，请检查 src/lib/parse.js 的 flattenNav。",
    );
  }

  const payload = {
    ok: true,
    data: {
      ...flat,
      sourceUrl: url,
      fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      cached: false,
      stale: false,
      cacheAgeSeconds: 0,
      mode: "prebuilt",
    },
  };

  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(payload), "utf8");

  const size = (Buffer.byteLength(JSON.stringify(payload), "utf8") / 1024).toFixed(0);
  console.log(`板块 ${flat.sections.length} 个，条目 ${flat.items.length} 条`);
  console.log(`已写入 public/data/nav.json（${size} KB）`);
}

main().catch((error) => {
  console.error("\n构建失败：" + error.message);
  process.exit(1);
});
