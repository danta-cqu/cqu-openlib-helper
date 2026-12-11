/**
 * 运行时配置。
 *
 * 与本地版 config.json 一一对应。部署到 Cloudflare 后没有文件系统，
 * 因此配置以模块常量的形式随代码一起发布；要改规则就改这里再重新部署。
 */
export const CONFIG = {
  site: {
    baseUrl: "https://cqu-openlib.cn",
    apiBaseUrl: "https://api.cqu-openlib.cn",
    navIndexPath: "/nav-index.json",
    docMirrorTemplate: "{path}.md",
    allowedSections: [
      "/course",
      "/academic",
      "/club",
      "/skill",
      "/life",
      "/sundry",
      "/contributor",
    ],
    uploadFormPath: "/form/upload",
  },
  rules: {
    downloadLinkPatterns: [
      "^https://api\\.cqu-openlib\\.cn/file\\?key=[A-Za-z0-9]+$",
    ],
    fileKeyPattern: "[?&]key=([A-Za-z0-9]+)",
    markdownLinkPattern: "\\[([^\\]]*)\\]\\((https?://[^)\\s]+)\\)",
    metadataMarkerPattern: ":l-([a-z0-9-]+):`([^`]*)`",
    metadataLabels: {
      "l-book": "教材",
      "l-book-open": "书名",
      "l-user": "作者",
      "l-printer": "出版社",
      "l-calendar": "学期",
      "l-tag": "标签",
      "l-building-2": "学院",
      "l-file-text": "说明",
      "l-scan-barcode": "ISBN",
    },
    placeholderPatterns: ["(?m)^placeholder:\\s*\\S+"],
    minContentChars: 80,
    ignoreInternalHosts: ["cqu-openlib.cn", "www.cqu-openlib.cn"],
  },
  network: {
    timeoutMs: 15000,
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 CQU-openlib-Downloader/2.0 (Cloudflare Worker)",
    maxResponseBytes: 4194304,
    retries: 2,
  },
  cache: {
    navTtlSeconds: 21600,
    docTtlSeconds: 900,
  },
  download: {
    mode: "browser",
  },
  sync: {
    /*
     * 数据镜像地址（按顺序尝试，第一个成功为止）。
     *
     * 为什么需要它：源站没有任何 CORS 头，浏览器（尤其 file:// 打开时）读不到
     * cqu-openlib.cn 的响应，所以“自动更新”只能靠一份允许跨域读取的镜像。
     *
     * 每一项是「目录」而不是具体文件，程序会自动拼 version.json / latest.json。
     * 换成自己的仓库时只改这里，然后重新构建即可：
     *   https://cdn.jsdelivr.net/gh/<用户名>/<仓库>@main/offline/data/
     *
     * 留空数组 = 完全离线，只用本地快照。
     *
     * CI 里会用环境变量自动填好，不用手改：
     *   OPENLIB_MIRROR=https://cdn.jsdelivr.net/gh/<用户>/<仓库>@data/offline/data/
     */
    mirrors: (
      // Worker 运行时没有 process，必须判断一下，否则线上会直接报错。
      (typeof process !== "undefined" && process.env && process.env.OPENLIB_MIRROR) || ""
    )
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    // 页面开着时多久复查一次（小时）。数据本身由 GitHub Actions 每天更新，
    // 客户端查太勤没有意义，还会浪费流量。
    intervalHours: 6,
    // 单次请求超时。version.json 很小，8 秒足够；下载完整数据给得更宽。
    timeoutMs: 8000,
    downloadTimeoutMs: 25000,
  },
};

/** 解析器输出结构变化时递增，使旧缓存失效。 */
export const CACHE_VERSION = 2;
