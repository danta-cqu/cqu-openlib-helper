/**
 * 上游文本抓取（由 Python 版 fetch.py 移植）。
 *
 * 本地版需要自己处理 TLS 1.2 回退，是因为部分校园网络会重置 TLS 1.3 握手；
 * Cloudflare 边缘出站不走那条链路，因此这里只保留超时、重试、重定向校验和大小上限。
 */

export class FetchError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.name = "FetchError";
    this.retryable = retryable;
  }
}

const ALLOWED_HOSTS = new Set([
  "cqu-openlib.cn",
  "www.cqu-openlib.cn",
  "api.cqu-openlib.cn",
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function validateUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new FetchError("URL 格式无效");
  }
  if (parsed.protocol !== "https:") throw new FetchError("只允许 https URL");
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new FetchError(`不允许访问的主机: ${parsed.hostname || "(空)"}`);
  }
  if (parsed.username || parsed.password) {
    throw new FetchError("URL 不能包含用户名或密码");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new FetchError("只允许默认 HTTPS 端口");
  }
}

function looksLikeHtml(text) {
  const head = text.slice(0, 512).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<head") ||
    head.startsWith("<script")
  );
}

async function requestOnce(url, cfg, accept) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.network.timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": cfg.network.userAgent,
        Accept: accept,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
        "Accept-Encoding": "gzip, deflate, br",
      },
    });

    // 重定向到白名单之外的主机时直接拒绝，避免被上游牵着走。
    validateUrl(response.url || url);

    if (response.status >= 400) {
      throw new FetchError(
        `服务器返回 HTTP ${response.status}`,
        response.status === 429 || response.status >= 500,
      );
    }

    const declared = Number(response.headers.get("Content-Length") || 0);
    if (declared && declared > cfg.network.maxResponseBytes) {
      throw new FetchError(
        `响应超过大小上限 ${cfg.network.maxResponseBytes} 字节，已中止`,
      );
    }

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > cfg.network.maxResponseBytes) {
      throw new FetchError(
        `响应超过大小上限 ${cfg.network.maxResponseBytes} 字节，已中止`,
      );
    }

    const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    if (looksLikeHtml(text)) {
      throw new FetchError(
        "返回的是 HTML 页面而不是预期的文本。站点可能修改了导航或 Markdown 镜像路径，" +
          "请调整 src/lib/config.js 中的 site.navIndexPath / site.docMirrorTemplate。",
      );
    }
    return text;
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (error && error.name === "AbortError") {
      throw new FetchError("请求超时", true);
    }
    throw new FetchError(`网络错误: ${error && error.message ? error.message : error}`, true);
  } finally {
    clearTimeout(timer);
  }
}

export async function getText(url, cfg, accept = "text/markdown") {
  validateUrl(url);
  const attempts = Math.max(1, Number(cfg.network.retries || 0) + 1);
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await requestOnce(url, cfg, accept);
    } catch (error) {
      lastError = error;
      if (!(error instanceof FetchError) || !error.retryable) break;
      if (attempt + 1 < attempts) await sleep(500 * (attempt + 1));
    }
  }

  throw new FetchError(
    `请求失败: ${lastError && lastError.message ? lastError.message : lastError}`,
  );
}
