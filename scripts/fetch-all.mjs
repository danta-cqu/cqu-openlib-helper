/**
 * 离线版数据抓取：把全部课程页面抓下来、解析、缓存在本地。
 *
 * 为什么必须预抓：离线版用 file:// 打开，浏览器把它当作不透明来源，
 * 任何跨域 fetch 都会被 CORS 拒绝。只有把数据先落成同目录的 JS 文件，
 * 双击 index.html 才能真的用起来。
 *
 * 礼貌约定：全局每 200ms 才发一个请求（约 5 请求/秒），失败退避重试，
 * 已抓过的页面有缓存，中断后重跑会跳过，不会重复打扰站点。
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../src/lib/config.js";
import { Rules } from "../src/lib/rules.js";
import { parseDocument } from "../src/lib/parse.js";
import { docUrl } from "../src/lib/paths.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(root, "offline", ".cache");
await mkdir(cacheDir, { recursive: true });

const args = process.argv.slice(2);
const limitArg = args.find((a) => a.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : Infinity;
const concurrency = 4;
const delayMs = 200;

/*
 * 增量抓取：--shard=2/7 表示「只抓下标 2、步长 7 的那一片」。
 *
 * 为什么要分片：全站 4843 个页面，跑一遍要 16 分钟、4843 次请求。天天这么抓
 * 对学校站点不礼貌，也会被当成爬虫。分 7 片后每天只动 1/7（约 690 次请求），
 * 七天覆盖全站一遍，任何更新最迟一周内可见，而每天的负担只有原来的七分之一。
 */
const shardArg = args.find((a) => a.startsWith("--shard="));
let shardIndex = 0;
let shardCount = 1;
if (shardArg) {
  const value = shardArg.split("=")[1];
  if (value === "auto") {
    // 按 UTC 天序号取模：同一天无论跑几次都抓同一片，第二天自动换下一片。
    shardCount = 7;
    shardIndex = Math.floor(Date.now() / 86400000) % shardCount;
  } else {
    const [a, b] = value.split("/").map(Number);
    if (Number.isInteger(a) && Number.isInteger(b) && b > 0 && a >= 0 && a < b) {
      shardIndex = a;
      shardCount = b;
    } else {
      console.error("--shard 格式应为 i/n 或 auto，例如 --shard=0/7");
      process.exit(1);
    }
  }
}

// 强制重抓：忽略本地缓存，抓到的页面立即回写。分片模式默认就是要重抓。
const force = args.includes("--force") || shardCount > 1;

const rules = new Rules(CONFIG);

/*
 * 代理支持。
 * Node 自带的 fetch 不读 HTTPS_PROXY，在需要走代理的网络里会直接 fetch failed。
 * 这里只在检测到代理变量时才尝试接管全局请求，没有代理时完全不影响。
 */
const proxyUrl =
  process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
if (proxyUrl) {
  try {
    const undici = await import("undici");
    undici.setGlobalDispatcher(new undici.ProxyAgent(proxyUrl));
    console.log(`检测到代理：${proxyUrl}`);
  } catch {
    console.warn("检测到代理变量，但没装 undici，已按直连处理。需要时执行：npm i -D undici");
  }
}

/* ------------------------------------------------------------ 全局节流器 */

let lastSlot = 0;
async function takeSlot() {
  const now = Date.now();
  const wait = Math.max(0, 200 - (now - lastSlot));
  lastSlot = now + wait;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

/* ---------------------------------------------------------------- 抓单页 */

async function fetchDoc(path, { force = false } = {}) {
  const key = createHash("sha1").update(path).digest("hex").slice(0, 20) + ".json";
  const file = join(cacheDir, key);
  if (!force && existsSync(file)) {
    try {
      const cached = JSON.parse(await readFile(file, "utf8"));
      return { status: cached.__status || "ok", doc: cached };
    } catch {
      // 缓存损坏，重抓
    }
  }

  const url = docUrl(path, CONFIG);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await takeSlot();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CONFIG.network.timeoutMs);
      let response;
      try {
        response = await fetch(url, {
          headers: {
            "User-Agent": CONFIG.network.userAgent,
            Accept: "text/markdown",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (response.status === 404) {
        const record = { path, __status: "missing" };
        await writeFile(file, JSON.stringify(record), "utf8");
        return { status: "missing", doc: record };
      }
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        const record = { path, __status: "error", __code: response.status };
        await writeFile(file, JSON.stringify(record), "utf8");
        return { status: "error", doc: record };
      }

      const text = await response.text();
      const doc = parseDocument(text, path, rules, url);
      doc.__status = "ok";
      await writeFile(file, JSON.stringify(doc), "utf8");
      return { status: "ok", doc };
    } catch (error) {
      if (attempt === 2) {
        const record = { path, __status: "error", __message: String(error.message || error) };
        await writeFile(file, JSON.stringify(record), "utf8");
        return { status: "error", doc: record };
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  return { status: "error", doc: { path, __status: "error" } };
}

/* ------------------------------------------------------------------ 主流程 */

const navRaw = JSON.parse(await readFile(join(root, "public", "data", "nav.json"), "utf8"));
const allItems = navRaw.data.items;
const selected = allItems.filter((_, index) => index % shardCount === shardIndex);
const items = selected.slice(0, limit);
const fetchedPaths = items.map((item) => item.path);

console.log(
  `共 ${items.length} 个页面${shardCount > 1 ? `（全站 ${allItems.length}，本片 ${shardIndex + 1}/${shardCount}）` : ""}，` +
    `并发 ${concurrency}，每 ${delayMs}ms 一个请求\n`,
);

const stats = { ok: 0, empty: 0, missing: 0, error: 0 };
let done = 0;
const started = Date.now();

let cursor = 0;
async function worker(id) {
  while (cursor < items.length) {
    const index = cursor;
    cursor += 1;
    const item = items[index];
    const { status, doc } = await fetchDoc(item.path, { force });

    if (status === "ok") {
      if (doc.hasContent) stats.ok += 1;
      else stats.empty += 1;
    } else if (status === "missing") stats.missing += 1;
    else stats.error += 1;

    done += 1;
    if (done % 50 === 0 || done === items.length) {
      const elapsed = (Date.now() - started) / 1000;
      const rate = done / elapsed;
      const eta = Math.round((items.length - done) / rate);
      process.stdout.write(
        `\r${done}/${items.length}  有内容 ${stats.ok}  空页 ${stats.empty}  ` +
          `缺失 ${stats.missing}  失败 ${stats.error}  剩余约 ${eta}s   `,
      );
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));

console.log("\n");
console.log("抓取完成：");
console.log(`  有内容  ${stats.ok}`);
console.log(`  空页面  ${stats.empty}`);
console.log(`  不存在  ${stats.missing}`);
console.log(`  失败    ${stats.error}`);
console.log(`  耗时    ${Math.round((Date.now() - started) / 1000)}s`);
console.log(`\n缓存目录：${cacheDir}`);

/*
 * 记录这一轮抓了哪些页面。
 *
 * 构建脚本靠它区分「这轮刚抓过、结果可信」和「这轮没碰、要沿用旧数据」。
 * 没有这份清单，分片模式会把没抓到的课程全当成“已经被删了”。
 */
await writeFile(
  join(cacheDir, "manifest.json"),
  JSON.stringify(
    {
      fetchedAt: new Date().toISOString(),
      shard: `${shardIndex}/${shardCount}`,
      total: allItems.length,
      fetched: fetchedPaths.length,
      paths: fetchedPaths,
      stats,
    },
    null,
    0,
  ),
  "utf8",
);
