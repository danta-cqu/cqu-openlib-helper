/**
 * Cloudflare Worker 入口。
 *
 * 与本地版的分工差异：
 *  - 导航索引在构建阶段抓取、拍平成 JSON，作为静态资源发布（/data/nav.json）。
 *    这样每次打开页面都不必再打上游，响应快、CPU 几乎为零，也不会给站点添负担。
 *  - 课程页面按需实时抓取（每页只有几 KB），解析后用 Cache API 缓存 15 分钟。
 *  - 文件下载仍然由浏览器直连 api.cqu-openlib.cn，Worker 不接触文件内容。
 */

import { CONFIG, CACHE_VERSION } from "./lib/config.js";
import { Rules } from "./lib/rules.js";
import { parseDocument } from "./lib/parse.js";
import {
  BadPath,
  normalizeDocPath,
  docUrl,
  officialPageUrl,
  uploadFormUrl,
} from "./lib/paths.js";
import { getText, FetchError } from "./lib/fetch.js";

const VERSION = "2.0.0";
const RULES = new Rules(CONFIG);
const CACHE = caches.default;
const INFLIGHT = new Map();

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join("; ");

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

function json(payload, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": maxAge > 0 ? `public, max-age=${maxAge}` : "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function withSecurityHeaders(source, isHtml) {
  const headers = new Headers(source.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (isHtml) headers.set("Content-Security-Policy", CSP);
  return headers;
}

async function serveAsset(request, env) {
  const url = new URL(request.url);
  const target = new URL(
    url.pathname === "/" ? "/index.html" : url.pathname,
    url.origin,
  );
  const response = await env.ASSETS.fetch(new Request(target.toString(), request));
  const isHtml = (response.headers.get("Content-Type") || "").includes("text/html");
  return new Response(response.body, {
    status: response.status,
    headers: withSecurityHeaders(response, isHtml),
  });
}

/** 导航索引是构建产物，直接透传，不做任何解析。 */
async function serveNav(request, env) {
  const url = new URL(request.url);
  const target = new URL("/data/nav.json", url.origin);
  const response = await env.ASSETS.fetch(new Request(target.toString(), request));
  if (!response.ok) {
    return json(
      {
        ok: false,
        error:
          "导航索引尚未生成。请在本地执行 build-nav.bat 后再部署（会生成 public/data/nav.json）。",
      },
      503,
    );
  }
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", `public, max-age=${CONFIG.cache.navTtlSeconds}`);
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, { status: 200, headers });
}

async function handleDoc(url, ctx) {
  const rawPath = url.searchParams.get("path") || "";
  const force = TRUE_VALUES.has(
    (url.searchParams.get("refresh") || "").toLowerCase(),
  );

  // 先校验路径，非法请求根本不会走到上游。
  const path = normalizeDocPath(rawPath, CONFIG);

  const cacheKey = new Request(
    `https://cqu-openlib.invalid/doc/v${CACHE_VERSION}/${encodeURIComponent(path)}`,
    { method: "GET" },
  );

  if (!force) {
    const hit = await CACHE.match(cacheKey);
    if (hit) return hit;
  }

  const inflightKey = `${path}|${force ? "f" : "n"}`;
  const pending = INFLIGHT.get(inflightKey);
  if (pending) return pending;

  const task = (async () => {
    const target = docUrl(path, CONFIG);
    const text = await getText(target, CONFIG, "text/markdown");
    const parsed = parseDocument(text, path, RULES, target);
    parsed.officialUrl = officialPageUrl(path, CONFIG);
    parsed.uploadFormUrl = uploadFormUrl(CONFIG);
    parsed.fetchedAt = isoNow();
    parsed.version = VERSION;
    parsed.cached = false;
    parsed.stale = false;
    parsed.cacheAgeSeconds = 0;

    const response = new Response(JSON.stringify({ ok: true, data: parsed }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${CONFIG.cache.docTtlSeconds}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
    ctx.waitUntil(CACHE.put(cacheKey, response.clone()));
    return response;
  })().finally(() => INFLIGHT.delete(inflightKey));

  INFLIGHT.set(inflightKey, task);
  return task;
}

function configForUi() {
  // 字段必须和本地版 public_config() 完全一致，否则前端“规则”弹窗会显示空值。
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
    tlsMode: "平台默认（Cloudflare 边缘）",
    downloadMode: CONFIG.download.mode,
    newTab: true,
    showFirstRunTip: true,
    cacheTtlSeconds: CONFIG.cache.docTtlSeconds,
    requestDelayMs: null,
    version: VERSION,
    officialBase: base,
    runtime: "cloudflare-worker",
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ ok: false, error: "只支持 GET 请求" }, 405);
    }

    try {
      if (pathname === "/api/health") {
        return json({
          ok: true,
          data: {
            status: "ok",
            version: VERSION,
            runtime: "cloudflare-worker",
            now: isoNow(),
            colo: request.cf ? request.cf.colo : null,
            nav: { mode: "prebuilt", ttlSeconds: CONFIG.cache.navTtlSeconds },
            docCacheTtlSeconds: CONFIG.cache.docTtlSeconds,
            allowedSections: CONFIG.site.allowedSections,
          },
        });
      }

      if (pathname === "/api/config") {
        return json({ ok: true, data: configForUi() });
      }

      if (pathname === "/api/nav") {
        return await serveNav(request, env);
      }

      if (pathname === "/api/doc") {
        return await handleDoc(url, ctx);
      }

      if (pathname === "/api" || pathname === "/api/") {
        return json({
          ok: true,
          data: {
            name: "CQU-openlib Downloader",
            version: VERSION,
            runtime: "cloudflare-worker",
            endpoints: [
              "/api/health",
              "/api/config",
              "/api/nav",
              "/api/doc?path=/course/课程名",
            ],
          },
        });
      }

      if (pathname.startsWith("/api/")) {
        return json({ ok: false, error: "未找到该接口" }, 404);
      }

      return await serveAsset(request, env);
    } catch (error) {
      if (error instanceof BadPath) {
        return json({ ok: false, error: error.message }, 400);
      }
      if (error instanceof FetchError) {
        return json({ ok: false, error: error.message }, 502);
      }
      if (error && error.message && error.message.includes("导航索引格式不正确")) {
        return json({ ok: false, error: error.message }, 502);
      }
      return json(
        {
          ok: false,
          error: `服务内部错误: ${error && error.message ? error.message : error}`,
        },
        500,
      );
    }
  },
};
