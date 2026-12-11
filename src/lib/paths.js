/**
 * 页面路径校验（由 Python 版 paths.py 移植）。
 *
 * 这里唯一的职责是：在把用户传来的 path 拼进上游 URL 之前，
 * 确保它落在允许的板块内、不含穿越片段、不含被编码过的分隔符。
 */

const BAD_PATH_CHARS = /[\x00-\x1f\x7f\\]/;
const BAD_PERCENT = /%(?:2e|2f|5c)/i;

export class BadPath extends Error {}

function encodePath(path) {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function normalizeDocPath(raw, cfg) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new BadPath("缺少 path 参数");
  }
  let path = raw.trim();
  if (path.length > 512) throw new BadPath("path 过长");
  if (BAD_PATH_CHARS.test(path) || BAD_PERCENT.test(path)) {
    throw new BadPath("path 含有非法字符");
  }

  path = path.split("?")[0].split("#")[0];
  if (!path.startsWith("/")) throw new BadPath("path 必须以 / 开头");
  if (path.includes("//")) throw new BadPath("path 不能包含连续斜杠");
  if (path.split("/").some((part) => part === ".." || part === ".")) {
    throw new BadPath("path 不能包含 . 或 .. 片段");
  }

  path = path.replace(/\/+$/, "");
  if (path.toLowerCase().endsWith(".md")) path = path.slice(0, -3);
  if (!path) throw new BadPath("path 不能是站点根路径");

  const allowed = cfg.site.allowedSections;
  const ok = allowed.some(
    (section) => path === section || path.startsWith(section + "/"),
  );
  if (!ok) {
    throw new BadPath("path 不在允许的板块内: " + allowed.join(", "));
  }
  return path;
}

export function docUrl(path, cfg) {
  const template = cfg.site.docMirrorTemplate;
  let relative = template.replace("{path}", encodePath(path));
  if (!relative.startsWith("/")) relative = "/" + relative;
  return cfg.site.baseUrl.replace(/\/+$/, "") + relative;
}

export function navUrl(cfg) {
  return cfg.site.baseUrl.replace(/\/+$/, "") + cfg.site.navIndexPath;
}

export function officialPageUrl(path, cfg) {
  return cfg.site.baseUrl.replace(/\/+$/, "") + encodePath(path);
}

export function uploadFormUrl(cfg) {
  return officialPageUrl(cfg.site.uploadFormPath || "/form/upload", cfg);
}
