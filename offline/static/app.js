"use strict";

/* ------------------------------------------------------------------ utils */

const $ = (selector) => document.querySelector(selector);

function el(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined && options.text !== null) node.textContent = String(options.text);
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value === null || value === undefined || value === false) continue;
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  if (options.on) {
    for (const [event, handler] of Object.entries(options.on)) {
      node.addEventListener(event, handler);
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function safeHttpUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function hostOf(value) {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function sectionLabelFor(path) {
  const section = state.sections.find(
    (item) => path === item.path || path.startsWith(item.path + "/")
  );
  return section ? section.label : "";
}

function formatDateTime(value) {
  if (!value) return "未知时间";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function skeletonList(rows = 5) {
  const wrap = el("div", { className: "list-skeleton", attrs: { "aria-hidden": "true" } });
  for (let i = 0; i < rows; i += 1) wrap.append(el("span"));
  return wrap;
}

function spinnerCard(message) {
  return el(
    "section",
    { className: "panel state-card", attrs: { "aria-live": "polite" } },
    el("div", { className: "spinner", attrs: { "aria-hidden": "true" } }),
    el("p", { text: message })
  );
}

function linkButton(label, href, extra = "btn") {
  return el(
    "a",
    {
      className: extra,
      text: label,
      attrs: { href, target: "_blank", rel: "noopener noreferrer" },
    }
  );
}

/* ------------------------------------------------------------------ state */

const state = {
  config: null,
  nav: null,
  items: [],
  sections: [],
  section: "all",
  query: "",
  limit: 80,
  currentPath: null,
  currentItem: null,
  doc: null,
  docLoading: false,
  docError: null,
  navError: null,
  requestId: 0,
  view: "welcome",
  files: [],
  filesByCourse: null,
};

const els = {
  main: $("#main"),
  sidebar: $("#sidebar"),
  search: $("#search-input"),
  chips: $("#section-chips"),
  list: $("#course-list"),
  count: $("#list-count"),
  clear: $("#clear-filter"),
  theme: $("#theme-btn"),
  menu: $("#menu-btn"),
  backdrop: $("#backdrop"),
  toast: $("#toast"),
  rulesBtn: $("#rules-btn"),
  dialog: $("#rules-dialog"),
  dialogContent: $("#rules-content"),
  dialogClose: $("#rules-close"),
  refresh: $("#refresh-btn"),
};

/* -------------------------------------------------------------------- api */

/*
 * 离线版的“接口层”。
 * 原来的实现是 fetch("/api/...")，但用 file:// 双击打开时浏览器会以 CORS 为由
 * 拒绝所有 fetch，所以这里改成直接读 data/bundle.js 预先挂到 window.OL 上的对象。
 * 上层调用方完全不用改：输入还是 "/api/doc?path=..."，输出还是 doc 对象。
 */

let offlineIndex = null;

function offlineNav() {
  const data = window.OL;
  if (!data) {
    throw new Error(
      "没有找到数据文件。请确认 data/bundle.js 与 index.html 在同一个文件夹里，且没有被解压工具改名。",
    );
  }
  if (!offlineIndex) {
    offlineIndex = new Map();
    for (const item of data.nav.items || []) offlineIndex.set(item.path, item);
  }
  return data;
}

function emptyDoc(path, data) {
  const item = offlineIndex.get(path);
  return {
    path,
    title: (item && item.title) || path.split("/").pop(),
    updated: null,
    placeholder: true,
    hasContent: false,
    headings: [],
    resources: [],
    externals: [],
    stats: { files: 0, externals: 0 },
    officialUrl: data.config.siteBaseUrl.replace(/\/+$/, "") + path,
    uploadFormUrl: data.config.uploadFormUrl,
  };
}

async function api(path) {
  const data = offlineNav();

  if (path.startsWith("/api/nav")) {
    return data.nav;
  }

  if (path.startsWith("/api/config")) {
    return data.config;
  }

  if (path.startsWith("/api/doc")) {
    const match = /[?&]path=([^&]*)/.exec(path);
    const raw = match ? decodeURIComponent(match[1]) : "";
    const key = raw.replace(/\/+$/, "").replace(/\.md$/i, "");
    return data.courses[key] || emptyDoc(key, data);
  }

  throw new Error("离线版没有这个接口：" + path);
}


/* --------------------------------------------------------------- data sync */

/*
 * 自动更新：让同一份文件不必重新下载也能拿到新数据。
 *
 * 三道闸门，都是为了别浪费你的流量：
 *   1. 先读 version.json（不到 200 字节），版本没变就到此为止；
 *   2. 只有课程目录变了才拉 nav-lite.json；
 *   3. 只有数据变了才拉 latest.json（约 350 KB）。
 *
 * 四件事必须成立：
 *   - 没配镜像      -> 完全不联网，只用本地快照
 *   - 断网 / 镜像挂 -> 静默降级，界面照常用，只有手动点才说明原因
 *   - 拉到新数据    -> 就地替换并重建索引，当前搜索结果立刻是新的
 *   - 关掉再打开    -> 上次同步的数据还在（localStorage），不用等网络
 */

const SYNC_DATA_KEY = "openlib-sync-data-v1";
const SYNC_URLS_KEY = "openlib-sync-urls-v1";
const SYNC_LAST_KEY = "openlib-sync-last-v1";
const AUTO_CHECK_MIN_GAP = 30 * 60 * 1000;

const syncState = {
  busy: false,
  lastCheckAt: 0,
  result: "idle",
  error: "",
  mirror: "",
  timer: null,
};

function readStore(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    /* file:// 下部分浏览器禁用它，当作没有缓存 */
    return null;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    /* 配额满或禁用，忽略：内存里仍然是新的，只是下次要重新拉 */
    return false;
  }
}

function dataVersion(meta) {
  return (meta && meta.generatedAt) || "";
}

function isNewer(remote, local) {
  if (!remote) return false;
  if (!local) return true;
  const a = new Date(remote).getTime();
  const b = new Date(local).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return remote !== local;
  return a > b;
}

/** 上次同步下来的数据，如果比文件里自带的新，就直接用它，省一次网络等待。 */
function restoreSyncedData() {
  const cached = readStore(SYNC_DATA_KEY);
  const data = window.OL;
  if (!cached || !data || !cached.courses) return false;
  if (!isNewer(cached.generatedAt, dataVersion(data.meta))) return false;
  data.courses = cached.courses;
  data.meta = Object.assign({}, data.meta, cached.meta || {}, { restored: true });
  if (cached.nav && cached.nav.items) {
    data.nav = Object.assign({}, data.nav, cached.nav);
  }
  offlineIndex = null;
  return true;
}

function persistSyncedData() {
  const data = window.OL;
  if (!data) return;
  writeStore(SYNC_DATA_KEY, {
    generatedAt: dataVersion(data.meta),
    meta: { generatedAt: dataVersion(data.meta), withContent: data.meta.withContent },
    courses: data.courses,
    nav: { items: data.nav.items, sections: data.nav.sections, generatedAt: data.nav.generatedAt },
  });
}

/** 镜像目录统一成以 / 结尾，后面直接拼文件名。 */
function normalizeMirror(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.endsWith("/") ? text : text + "/";
}

function resolveMirrors() {
  const saved = readStore(SYNC_URLS_KEY);
  if (Array.isArray(saved) && saved.length) return saved.map(normalizeMirror).filter(Boolean);

  const configured = (state.config && state.config.syncMirrors) || [];
  const list = configured.map(normalizeMirror).filter(Boolean);

  // 用 http(s) 打开时，数据就在同一个站点里，同源读取没有跨域问题，
  // 放到第一位最省事，也不用依赖任何第三方 CDN。
  if (/^https?:$/.test(location.protocol)) list.unshift(new URL("data/", location.href).href);
  return list;
}

function saveMirrors(list) {
  const clean = list.map(normalizeMirror).filter(Boolean);
  if (clean.length) writeStore(SYNC_URLS_KEY, clean);
  else {
    try {
      localStorage.removeItem(SYNC_URLS_KEY);
    } catch {
      /* ignore */
    }
  }
}

async function fetchJson(url, timeoutMs) {
  let controller = null;
  let timer = null;
  try {
    if (typeof AbortController === "function") {
      controller = new AbortController();
      timer = window.setTimeout(() => controller.abort(), timeoutMs);
    }
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller ? controller.signal : undefined,
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

function applyRemoteCourses(courses, meta) {
  const data = window.OL;
  if (!data || !courses) return;
  data.courses = courses;
  data.meta = Object.assign({}, data.meta, meta || {});
  offlineIndex = null;
  buildFileIndex();
}

function applyRemoteNav(navLite) {
  const data = window.OL;
  if (!data || !navLite || !Array.isArray(navLite.items)) return false;
  data.nav = Object.assign({}, data.nav, {
    items: navLite.items,
    sections: navLite.sections || data.nav.sections,
    count: navLite.count || navLite.items.length,
    generatedAt: navLite.generatedAt || data.nav.generatedAt,
  });
  state.nav = data.nav;
  state.items = navLite.items;
  state.sections = navLite.sections || state.sections;
  offlineIndex = null;
  renderChips();
  renderList();
  return true;
}

/**
 * 依次尝试各镜像，返回第一个能读到 version.json 的目录。
 * 这是唯一必须每次都走的请求，所以它必须小、必须快、必须容错。
 */
async function probeMirror(mirrors) {
  let lastError = "";
  for (const mirror of mirrors) {
    try {
      const info = await fetchJson(mirror + "version.json", syncTimeout());
      if (info && info.generatedAt) return { mirror, info };
      lastError = "版本文件格式不对";
    } catch (error) {
      lastError = (error && error.name === "AbortError" ? "请求超时" : (error && error.message) || "网络不可用");
    }
  }
  throw new Error(lastError || "没有可用的镜像");
}

function syncTimeout() {
  const value = state.config && state.config.syncTimeoutMs;
  return typeof value === "number" && value > 0 ? value : 8000;
}

function downloadTimeout() {
  const value = state.config && state.config.downloadTimeoutMs;
  return typeof value === "number" && value > 0 ? value : 25000;
}

async function checkForUpdates(options = {}) {
  const manual = !!options.manual;
  const mirrors = resolveMirrors();

  if (!mirrors.length) {
    syncState.result = "disabled";
    if (manual) askForMirror();
    return "disabled";
  }
  if (syncState.busy) return "busy";
  if (!manual && syncState.lastCheckAt && Date.now() - syncState.lastCheckAt < AUTO_CHECK_MIN_GAP) {
    return "throttled";
  }

  syncState.busy = true;
  updateSyncUi(manual ? "正在检查更新…" : "");

  try {
    const { mirror, info } = await probeMirror(mirrors);
    syncState.mirror = mirror;

    const data = window.OL;
    const localData = dataVersion(data.meta);
    const localNav = (data.nav && data.nav.generatedAt) || "";

    const navChanged = !!info.navGeneratedAt && info.navGeneratedAt !== localNav;
    const dataChanged = isNewer(info.generatedAt, localData);

    if (!navChanged && !dataChanged) {
      syncState.result = "current";
      syncState.error = "";
      if (manual) toast("已是最新（" + formatSnapshot(localData) + "）");
      return "current";
    }

    // 目录先更新：新课程随之出现在左侧，即使它的资料这轮还没抓到。
    if (navChanged) {
      try {
        const navLite = await fetchJson(mirror + "nav-lite.json", downloadTimeout());
        applyRemoteNav(navLite);
      } catch {
        /* 目录更新失败不致命，先更新数据 */
      }
    }

    if (dataChanged) {
      const payload = await fetchJson(mirror + "latest.json", downloadTimeout());
      if (!payload || !payload.courses || !payload.meta) throw new Error("数据格式不符");
      applyRemoteCourses(payload.courses, payload.meta);
      persistSyncedData();
      if (state.query) renderSearchView(state.query);
      else if (state.view === "doc" && state.currentPath) {
        const fresh = data.courses[state.currentPath];
        if (fresh) renderDoc(fresh);
      }
      toast("数据已更新至 " + formatSnapshot(payload.meta.generatedAt));
    } else if (manual) {
      toast("课程目录已更新");
    }

    syncState.result = "updated";
    syncState.error = "";
    return "updated";
  } catch (error) {
    const reason =
      error && error.name === "AbortError"
        ? "请求超时"
        : (error && error.message) || "网络不可用";
    syncState.result = "failed";
    syncState.error = reason;
    if (manual) toast("检查更新失败：" + reason + "（继续使用当前数据）");
    return "failed";
  } finally {
    syncState.busy = false;
    syncState.lastCheckAt = Date.now();
    writeStore(SYNC_LAST_KEY, { at: syncState.lastCheckAt, result: syncState.result });
    updateSyncUi();
  }
}

function formatSnapshot(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "未知时间");
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
    " " + pad(date.getHours()) + ":" + pad(date.getMinutes())
  );
}

function relativeTime(ms) {
  const diff = Date.now() - ms;
  if (diff < 60 * 1000) return "刚刚";
  if (diff < 60 * 60 * 1000) return Math.round(diff / 60000) + " 分钟前";
  if (diff < 24 * 60 * 60 * 1000) return Math.round(diff / 3600000) + " 小时前";
  return Math.round(diff / 86400000) + " 天前";
}

/** 把「数据是哪一天的、有没有在自动更新」写清楚，别让人猜。 */
function updateSyncUi(prefix) {
  const note = document.getElementById("snapshot-note");
  const data = window.OL;
  if (note && data && data.meta) {
    const parts = ["数据 " + formatSnapshot(data.meta.generatedAt)];
    if (data.meta.withContent != null) parts.push(data.meta.withContent + " 门课有资料");
    if (prefix) parts.push(prefix);
    else if (syncState.lastCheckAt) parts.push(relativeTime(syncState.lastCheckAt) + "校验过");
    note.textContent = parts.join(" · ");
  }

  const badge = document.getElementById("sync-state");
  if (!badge) return;
  const mirrors = resolveMirrors();
  if (!mirrors.length) {
    badge.textContent = "自动更新：未配置数据源";
    badge.dataset.state = "off";
    return;
  }
  badge.dataset.state = syncState.result;
  const host = syncState.mirror ? hostOf(syncState.mirror) : hostOf(mirrors[0]);
  const label = {
    idle: "自动更新：已开启",
    current: "自动更新：已是最新",
    updated: "自动更新：刚更新过",
    failed: "自动更新：暂时连不上",
    disabled: "自动更新：未配置数据源",
  }[syncState.result] || "自动更新：已开启";
  badge.textContent = label + (host ? "（" + host + "）" : "");
}

/**
 * 什么时候自动查：
 *   - 打开 1.5 秒后查一次（先让界面能用，别挡路）
 *   - 之后每小时看一次表，够间隔才真发请求
 *   - 切回这个标签页时补查
 */
function scheduleAutoSync() {
  window.setTimeout(() => {
    checkForUpdates().catch(() => {});
  }, 1500);

  const intervalHours = (state.config && state.config.syncIntervalHours) || 6;
  const everyMs = Math.max(1, intervalHours) * 3600 * 1000;
  if (syncState.timer) window.clearInterval(syncState.timer);
  syncState.timer = window.setInterval(() => {
    checkForUpdates().catch(() => {});
  }, Math.min(everyMs, 3600 * 1000));

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && syncState.lastCheckAt) {
      checkForUpdates().catch(() => {});
    }
  });
}

/**
 * 没配镜像时，引导用户粘一个地址。
 * 用 prompt 而不是自建弹窗，是因为这里只出现一次，界面成本不值得。
 */
function askForMirror() {
  const current = resolveMirrors();
  const input = window.prompt(
    "想让这份文件自动跟着源站更新，需要填一个“数据镜像目录”：\n" +
      "一个允许跨域读取的地址，末尾带斜杠（里面应有 version.json）。\n" +
      "多个地址用逗号或空格隔开，会按顺序尝试。\n\n" +
      "留空 = 只用本地快照，不联网。",
    current[0] || "https://cdn.jsdelivr.net/gh/<用户名>/<仓库>@main/offline/data/",
  );
  if (input === null) return;
  const list = input.split(/[\s,，]+/).map((s) => s.trim()).filter(Boolean);
  if (!list.length) {
    saveMirrors([]);
    toast("已清除数据源，继续使用本地快照");
    updateSyncUi();
    return;
  }
  const bad = list.find((url) => !/^https:\/\//i.test(url));
  if (bad) {
    toast("地址要以 https:// 开头：" + bad);
    return;
  }
  saveMirrors(list);
  syncState.lastCheckAt = 0;
  checkForUpdates({ manual: true });
}

/* ------------------------------------------------------------------ theme */
function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem("openlib-theme");
  } catch {
    saved = null;
  }
  const theme =
    saved === "light" || saved === "dark"
      ? saved
      : window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  els.theme.textContent = theme === "dark" ? "☀" : "☾";
  const label = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
  els.theme.setAttribute("aria-label", label);
  els.theme.title = label;
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("openlib-theme", next);
  } catch {
    /* localStorage may be disabled; the toggle still works for this session */
  }
}

/* ------------------------------------------------------------------ toast */

let toastTimer = null;

function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    els.toast.hidden = true;
  }, 3200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("已复制链接");
    return;
  } catch {
    /* fall through to the older API */
  }
  const area = el("textarea", {
    className: "copy-helper",
    attrs: { readonly: true, "aria-hidden": "true", tabindex: "-1" },
  });
  area.value = text;
  document.body.append(area);
  area.select();
  try {
    document.execCommand("copy");
    toast("已复制链接");
  } catch {
    toast("复制失败，请手动选择链接");
  } finally {
    area.remove();
  }
}

/* ----------------------------------------------------------- file search */

/*
 * 搜索层：把「进课程 -> 翻文件 -> 点下载」压成一步。
 *
 * 启动时把 window.OL.courses 拍平成一个内存数组（约 950 条），
 * 之后每次输入都在本地过滤，不走网络，所以敲完即时出结果。
 *
 * 关键约束：文件 key 是随机串，无法由课程名推导，唯一可靠来源就是
 * 页面正文里的链接。因此这里的索引是「快照」，不是每次现算。
 */

const KIND_RULES = [
  [/教材|课本|教科书/, 0],
  [/试卷|试题|真题|期中|期末|模拟/, 1],
  [/习题|解答|答案|参考/, 2],
  [/课件|ppt|幻灯片|讲义/, 3],
  [/音频|听力|录音/, 4],
  [/实验|报告|手册/, 5],
];

function fileKindRank(resource) {
  // 分层匹配：标题最可信，分组和说明只是补充，避免「教材上册」把习题解答误判成教材。
  const layers = [
    resource.title || "",
    (resource.group || []).join(" "),
    ((resource.meta || {})["说明"] || []).join(" "),
  ];
  for (const text of layers) {
    if (!text) continue;
    for (const [pattern, rank] of KIND_RULES) {
      if (pattern.test(text)) return rank;
    }
  }
  return 6;
}

function firstMeta(resource, key) {
  const values = (resource.meta || {})[key];
  return Array.isArray(values) && values.length ? values[0] : "";
}

/*
 * 源站很多资源的标题是「教材」「试卷」「文档」这种泛词，单看标题根本分不清
 * 是期中还是期末、哪一学期。真正的区分信息在分组和元信息里，所以这里
 * 优先用「分组 · 学期 · 标签」当名字，把泛词降级成标签显示。
 */
const GENERIC_TITLES = new Set([
  "教材",
  "试卷",
  "素材",
  "文档",
  "答案",
  "课件",
  "习题",
  "讲义",
  "试卷+答案",
  "参考答案",
  "听力音频",
  "实验教材",
  "习题集",
  "复习资料",
  "教材习题解答",
]);

/** 给文件起一个「看得懂」的名字：书名 > 说明 > 可区分的分组/学期 > 标题。 */
function fileDisplayName(resource) {
  const book = firstMeta(resource, "书名");
  if (book) return book;
  const note = firstMeta(resource, "说明");
  if (note) return note;

  const title = (resource.title || "").trim();
  const group = Array.isArray(resource.group) ? resource.group : [];

  if (GENERIC_TITLES.has(title)) {
    const bits = [];
    if (group.length) bits.push(group[group.length - 1]);
    const term = firstMeta(resource, "学期");
    if (term) bits.push(term);
    const tag = firstMeta(resource, "标签");
    if (tag) bits.push(tag);
    if (bits.length) return bits.join(" · ");
  }

  if (title && group.length && !title.includes(group[0])) {
    return title + " · " + group.join(" / ");
  }
  return title || "未命名文件";
}

function downloadUrlOf(resource) {
  const direct = safeHttpUrl(resource.url);
  if (direct) return direct;
  if (resource.key) {
    const base = (state.config && state.config.apiBaseUrl) || "https://api.cqu-openlib.cn";
    return base.replace(/\/+$/, "") + "/file?key=" + encodeURIComponent(resource.key);
  }
  return null;
}

function buildFileIndex() {
  const data = offlineNav();
  const files = [];
  for (const [path, course] of Object.entries(data.courses || {})) {
    const item = offlineIndex.get(path) || {};
    const codes = item.codes || [];
    const courseTitle = course.title || path.split("/").pop();
    for (const resource of course.resources || []) {
      const name = fileDisplayName(resource);
      const meta = resource.meta || {};
      const hay = [
        courseTitle,
        path,
        codes.join(" "),
        resource.title || "",
        name,
        (resource.group || []).join(" "),
        ...Object.values(meta).flat(),
      ]
        .join(" ")
        .toLowerCase();
      files.push({
        coursePath: path,
        courseTitle,
        codes,
        name,
        title: resource.title || "",
        group: resource.group || [],
        meta,
        key: resource.key || "",
        url: downloadUrlOf(resource),
        rank: fileKindRank(resource),
        hay,
      });
    }
  }
  state.files = files;
  state.filesByCourse = new Map();
  for (const file of files) {
    if (!state.filesByCourse.has(file.coursePath)) state.filesByCourse.set(file.coursePath, []);
    state.filesByCourse.get(file.coursePath).push(file);
  }
  for (const list of state.filesByCourse.values()) {
    list.sort((a, b) => a.rank - b.rank);
  }
}

/*
 * 校园里的简称。输入“高数”却要用“高等数学”才能搜到，是最容易让人放弃的一步，
 * 所以这里做并集展开：原词和全称都能命中，不会因为展开丢掉原本的结果。
 */
const SEARCH_ALIASES = {
  高数: "高等数学",
  高代: "高等代数",
  线代: "线性代数",
  大物: "大学物理",
  大英: "大学英语",
  数电: "数字电子",
  模电: "模拟电子",
  计网: "计算机网络",
  计组: "计算机组成",
  材力: "材料力学",
  理力: "理论力学",
  运筹: "运筹学",
  复变: "复变函数",
  概统: "概率论与数理统计",
  离散: "离散数学",
  自控: "自动控制",
  通信: "通信原理",
  微机: "微机原理",
  毛概: "毛泽东思想",
  思修: "思想道德",
  马原: "马克思主义基本原理",
  近代史: "近现代史",
  政经: "政治经济学",
};

/** 支持空格分隔的多个关键词，全部命中才算匹配；单个词会展开常见简称。 */
function searchFiles(query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const groups = terms.map((term) => {
    const alias = SEARCH_ALIASES[term];
    return alias && alias !== term ? [term, alias.toLowerCase()] : [term];
  });
  return state.files.filter((file) =>
    groups.every((group) => group.some((term) => file.hay.includes(term)))
  );
}

function matchCourses(query) {
  const q = query.toLowerCase().trim();
  if (!q) return [];
  return state.items.filter((item) => {
    const hay = [item.title, item.path, ...(item.codes || [])].join(" ").toLowerCase();
    return hay.includes(q);
  });
}

function highlight(text, query) {
  const fragment = document.createDocumentFragment();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    fragment.append(document.createTextNode(text));
    return fragment;
  }
  const source = String(text);
  const lower = source.toLowerCase();
  const marks = new Array(source.length).fill(false);
  for (const term of terms) {
    let index = lower.indexOf(term);
    while (index !== -1) {
      for (let i = index; i < index + term.length && i < marks.length; i += 1) marks[i] = true;
      index = lower.indexOf(term, index + term.length);
    }
  }
  let buffer = "";
  let flagged = false;
  for (let i = 0; i < source.length; i += 1) {
    if (marks[i] !== flagged) {
      if (buffer) fragment.append(flagged ? el("mark", { text: buffer }) : document.createTextNode(buffer));
      buffer = "";
      flagged = marks[i];
    }
    buffer += source[i];
  }
  if (buffer) fragment.append(flagged ? el("mark", { text: buffer }) : document.createTextNode(buffer));
  return fragment;
}

function metaChips(file, limit = 3) {
  const wanted = ["出版社", "作者", "学院", "学期", "标签", "ISBN"];
  const chips = [];
  for (const label of wanted) {
    const value = firstMeta(file, label);
    if (!value) continue;
    // 名字里已经体现过的信息不再重复占位。
    if (file.name.includes(value)) continue;
    chips.push(label + " " + value);
    if (chips.length >= limit) break;
  }
  if (!chips.length && file.title && file.group.length) {
    chips.push(file.group.join(" / "));
  }
  return chips;
}

function fileRow(file, query) {
  const title = el("span", { className: "file-name" });
  title.append(highlight(file.name, query));

  const meta = el("div", { className: "file-meta" });
  for (const text of metaChips(file)) {
    meta.append(el("span", { className: "meta-chip", text }));
  }
  if (file.name !== file.title && file.title) {
    meta.append(el("span", { className: "meta-chip meta-kind", text: file.title }));
  }
  meta.append(
    el("span", {
      className: "meta-chip key-chip",
      text: file.key || "无 key",
      attrs: { title: "官方文件 key（不透明随机串）" },
    })
  );

  const main = el("div", { className: "file-main" }, title, meta);
  const actions = el("div", { className: "file-actions" });

  if (file.url) {
    actions.append(
      el("a", {
        className: "btn btn-primary btn-small",
        text: "下载",
        attrs: {
          href: file.url,
          target: "_blank",
          rel: "noopener noreferrer",
          title: "打开官方下载链接（浏览器会自行通过人机校验）",
        },
        on: { click: () => toast("正在打开官方下载链接…") },
      })
    );
    actions.append(
      el("button", {
        className: "icon-action",
        text: "⧉",
        attrs: { type: "button", title: "复制这个文件的下载链接", "aria-label": "复制下载链接" },
        on: { click: () => copyText(file.url) },
      })
    );
  } else {
    actions.append(el("span", { className: "muted small", text: "无直链" }));
  }

  return el("article", { className: "file-row" }, main, actions);
}

function copyLines(files, heading) {
  const lines = files
    .filter((file) => file.url)
    .map((file) => `${file.courseTitle}｜${file.name} ${file.url}`);
  if (!lines.length) {
    toast("这批结果没有可复制的链接");
    return;
  }
  copyText([heading, ...lines].filter(Boolean).join("\n"));
}

function renderSearchView(query) {
  const q = query.trim();
  const files = searchFiles(q);
  const matchedCourses = matchCourses(q);
  const panel = el("section", { className: "panel search-panel" });

  const groups = new Map();
  for (const file of files) {
    if (!groups.has(file.coursePath)) groups.set(file.coursePath, []);
    groups.get(file.coursePath).push(file);
  }

  const summary = el("div", { className: "search-summary" });
  summary.append(
    el("div", { className: "search-summary-main" },
      el("strong", { text: files.length ? `命中 ${files.length} 个文件` : "没有命中文件" }),
      el("span", {
        className: "muted",
        text: files.length ? `来自 ${groups.size} 门课` : "",
      })
    )
  );
  if (files.length) {
    summary.append(
      el("button", {
        className: "btn btn-small",
        type: "button",
        text: "复制全部链接",
        attrs: { type: "button", title: "按「课程｜文件名 链接」逐行复制，可直接发到群里" },
        on: { click: () => copyLines(files.slice(0, 80), `CQU-openlib 搜索结果：${q}`) },
      })
    );
  }
  panel.append(summary);

  if (!files.length) {
    panel.append(renderEmptySearch(q, matchedCourses));
    els.main.replaceChildren(panel);
    state.view = "search";
    return;
  }

  panel.append(
    el("p", {
      className: "search-hint muted small",
      text:
        "点「下载」会直接打开学校官方存储；首次可能出现一次人机校验页，等一两秒即开始下载，属正常现象。链接可单独复制发给同学。",
    })
  );

  const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const COLLAPSED = 20;
  const GROUP_LIMIT = 6;
  const renderGroup = (path, list) => {
    const group = document.createDocumentFragment();
    const head = el("div", { className: "group-head" });
    const headText = el("div", { className: "group-title" });
    headText.append(highlight(list[0].courseTitle, q));
    const code = (list[0].codes || [])[0];
    if (code) headText.append(el("span", { className: "code-badge", text: code }));
    headText.append(el("span", { className: "group-count", text: `${list.length} 个文件` }));

    const headActions = el("div", { className: "group-actions" });
    headActions.append(
      el("button", {
        className: "link-btn",
        type: "button",
        text: "复制本课全部",
        on: { click: () => copyLines(list, `${list[0].courseTitle}（CQU-openlib）`) },
      })
    );
    headActions.append(
      el("button", {
        className: "link-btn",
        type: "button",
        text: "课程详情",
        on: {
          click: () => {
            const item = state.items.find((candidate) => candidate.path === path);
            if (item) selectItem(item);
          },
        },
      })
    );

    head.append(headText, headActions);
    group.append(head);

    for (const file of list.slice(0, COLLAPSED)) group.append(fileRow(file, q));

    if (list.length > COLLAPSED) {
      group.append(
        el("button", {
          className: "more-btn",
          type: "button",
          text: `展开本课其余 ${list.length - COLLAPSED} 个文件`,
          on: {
            click: (event) => {
              const button = event.currentTarget;
              const rest = document.createDocumentFragment();
              for (const file of list.slice(COLLAPSED)) rest.append(fileRow(file, q));
              button.replaceWith(rest);
            },
          },
        })
      );
    }
    return group;
  };

  const first = ordered.slice(0, GROUP_LIMIT);
  for (const [path, list] of first) panel.append(renderGroup(path, list));

  if (ordered.length > GROUP_LIMIT) {
    const restCount = ordered.length - GROUP_LIMIT;
    panel.append(
      el("button", {
        className: "more-btn more-btn-wide",
        type: "button",
        text: `还有 ${restCount} 门课也有结果，展开全部`,
        on: {
          click: (event) => {
            const button = event.currentTarget;
            const rest = document.createDocumentFragment();
            for (const [path, list] of ordered.slice(GROUP_LIMIT)) {
              rest.append(renderGroup(path, list));
            }
            button.replaceWith(rest);
          },
        },
      })
    );
  }

  els.main.replaceChildren(panel);
  state.view = "search";
  els.main.scrollTop = 0;
}

/** 搜索框清空后，退回到原来正在看的东西。 */
function restoreMain() {
  if (state.currentPath && state.doc) {
    renderDoc(state.doc);
    return;
  }
  renderWelcome();
}

function renderEmptySearch(query, matchedCourses) {  const box = el("div", { className: "search-empty" });
  box.append(el("strong", { text: `没有找到与「${query}」有关的文件` }));

  if (matchedCourses.length) {
    box.append(
      el("p", {
        className: "muted",
        text:
          `站点里有 ${matchedCourses.length} 个同名条目，但页面还没有人上传资料 —— ` +
          `这是源站本身的现状，不是本工具漏抓。可以点开看看，或去源站上传。`,
      })
    );
    const links = el("div", { className: "search-empty-links" });
    for (const item of matchedCourses.slice(0, 6)) {
      links.append(
        el("button", {
          className: "chip",
          type: "button",
          text: item.title,
          on: { click: () => selectItem(item) },
        })
      );
    }
    box.append(links);
  } else {
    box.append(
      el("p", {
        className: "muted",
        text: "换个关键词试试：课程名、课程号、书名、作者、出版社、学期或标签都能搜。",
      })
    );
  }

  const base = (state.config && state.config.siteBaseUrl) || "https://cqu-openlib.cn";
  box.append(
    el("p", { className: "muted small" },
      "仍然找不到？",
      el("a", {
        className: "link-out",
        text: "去源站搜索 ↗",
        attrs: {
          href: base.replace(/\/+$/, "") + "/search?q=" + encodeURIComponent(query),
          target: "_blank",
          rel: "noopener noreferrer",
        },
      })
    )
  );
  return box;
}

/* -------------------------------------------------------------- navigation */

function filteredItems() {
  const query = state.query.trim().toLowerCase();
  return state.items.filter((item) => {
    if (state.section !== "all" && item.section !== state.section) return false;
    if (!query) return true;
    const haystack = [
      item.title,
      item.path,
      item.sectionLabel,
      ...(item.codes || []),
      ...(item.breadcrumb || []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

function renderChips() {
  const counts = new Map();
  for (const item of state.items) {
    counts.set(item.section, (counts.get(item.section) || 0) + 1);
  }
  const entries = [
    { id: "all", label: "全部", count: state.items.length },
    ...state.sections.map((section) => ({
      id: section.id,
      label: section.label,
      count: counts.get(section.id) || 0,
    })),
  ];
  els.chips.replaceChildren(
    ...entries.map((entry) => {
      const active = state.section === entry.id;
      return el(
        "button",
        {
          className: "chip" + (active ? " active" : ""),
          attrs: {
            type: "button",
            role: "tab",
            "aria-selected": active ? "true" : "false",
          },
          on: {
            click: () => {
              state.section = entry.id;
              state.limit = 80;
              renderChips();
              renderList();
            },
          },
        },
        el("span", { text: entry.label }),
        el("span", { className: "chip-count", text: String(entry.count) })
      );
    })
  );
}

function renderList() {
  if (state.navError) return;
  const items = filteredItems();
  const hasFilter = state.query.trim() !== "" || state.section !== "all";

  if (state.query.trim()) {
    els.count.textContent = `找到 ${items.length} 个结果`;
  } else {
    els.count.textContent = `共 ${state.items.length} 个条目`;
  }
  els.clear.hidden = !hasFilter;

  if (!items.length) {
    els.list.replaceChildren(
      el(
        "div",
        { className: "list-empty" },
        el("strong", { text: "没有匹配的条目" }),
        el("span", { text: "试试课程号，或换一个关键词。" })
      )
    );
    return;
  }

  const visible = items.slice(0, state.limit).map((item) => {
    const active = item.path === state.currentPath;
    const meta = el("span", { className: "course-meta" });
    const codes = item.codes || [];
    if (codes.length) {
      meta.append(el("span", { className: "code-badge", text: codes[0] }));
      if (codes.length > 1) {
        meta.append(el("span", { className: "code-badge", text: `+${codes.length - 1}` }));
      }
    }
    if (item.section !== "course" && item.sectionLabel) {
      meta.append(el("span", { className: "section-badge", text: item.sectionLabel }));
    }
    if (item.breadcrumb && item.breadcrumb.length) {
      meta.append(el("span", { className: "crumb", text: item.breadcrumb.join(" / ") }));
    }

    return el(
      "button",
      {
        className: "course-item" + (active ? " active" : ""),
        attrs: {
          type: "button",
          role: "option",
          "aria-selected": active ? "true" : "false",
          title: item.path,
          "data-path": item.path,
        },
        on: {
          click: () => selectItem(item),
        },
      },
      el("span", { className: "course-title", text: item.title }),
      meta.childNodes.length ? meta : null
    );
  });

  if (items.length > state.limit) {
    visible.push(
      el(
        "button",
        {
          className: "more-btn",
          attrs: { type: "button" },
          on: {
            click: () => {
              state.limit += 120;
              renderList();
            },
          },
        },
        `显示更多（剩余 ${items.length - state.limit}）`
      )
    );
  }
  els.list.replaceChildren(...visible);
}

function updateActive() {
  els.list.querySelectorAll(".course-item").forEach((button) => {
    const active = button.dataset.path === state.currentPath;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
}

function ensureVisible(item) {
  const items = filteredItems();
  const index = items.findIndex((candidate) => candidate.path === item.path);
  if (index === -1) {
    state.section = "all";
    state.query = "";
    els.search.value = "";
    const all = filteredItems();
    const allIndex = all.findIndex((candidate) => candidate.path === item.path);
    if (allIndex >= state.limit) {
      state.limit = Math.min(all.length, allIndex + 20);
    }
    renderChips();
    renderList();
    return;
  }
  if (index >= state.limit) {
    state.limit = Math.min(items.length, index + 20);
    renderList();
  }
}

function itemFromHash() {
  const raw = location.hash.replace(/^#/, "");
  if (!raw.startsWith("path=")) return null;
  let path = "";
  try {
    path = decodeURIComponent(raw.slice(5));
  } catch {
    return null;
  }
  if (!path.startsWith("/")) return null;
  const known = state.items.find((item) => item.path === path);
  if (known) return known;
  const title = path.split("/").filter(Boolean).pop() || path;
  return {
    path,
    title,
    codes: [],
    section: "",
    sectionLabel: sectionLabelFor(path),
    breadcrumb: [],
  };
}

function setHash(path, replace = false) {
  if (!path) return;
  const next = "#path=" + encodeURIComponent(path);
  if (location.hash === next) return;
  if (replace) {
    history.replaceState(null, "", next);
  } else {
    location.hash = next;
  }
}

/* ------------------------------------------------------------------ views */

function renderDocLoading(item) {
  const header = el("section", { className: "doc-header" });
  header.append(el("p", { className: "eyebrow", text: item.sectionLabel || "页面" }));
  header.append(el("h2", { text: item.title }));
  els.main.replaceChildren(
    header,
    spinnerCard("正在读取官方 Markdown 页面…")
  );
  document.title = `${item.title} · CQU-openlib 下载助手`;
}

function docHeader(doc, item) {
  const header = el("section", { className: "doc-header" });
  const crumb = el("div", { className: "doc-crumb" });
  crumb.append(el("span", { text: (item && item.sectionLabel) || sectionLabelFor(doc.path) || "页面" }));
  if (item && item.breadcrumb && item.breadcrumb.length) {
    crumb.append(el("span", { className: "sep", text: "/" }));
    crumb.append(el("span", { text: item.breadcrumb.join(" / ") }));
  }
  header.append(crumb);
  header.append(el("h2", { text: doc.title || (item && item.title) || "未命名页面" }));

  const meta = el("div", { className: "doc-meta" });
  for (const code of (item && item.codes) || []) {
    meta.append(el("span", { className: "code-badge", text: code }));
  }
  if (doc.updated) {
    meta.append(el("span", { className: "status-chip", text: "更新于 " + doc.updated }));
  }
  meta.append(el("span", { className: "status-chip", text: doc.cached ? "缓存结果" : "在线读取" }));
  meta.append(
    el("span", {
      className: "status-chip",
      text: `文件 ${(doc.stats && doc.stats.files) || 0} · 链接 ${(doc.stats && doc.stats.externals) || 0}`,
    })
  );
  header.append(meta);

  const actions = el("div", { className: "doc-actions" });
  const official = safeHttpUrl(doc.officialUrl);
  if (official) {
    actions.append(linkButton("打开官方页面 ↗", official));
  }
  actions.append(
    el(
      "button",
      {
        className: "btn",
        attrs: { type: "button" },
        on: {
          click: () => selectItem(state.currentItem, { fromHash: true, force: true }),
        },
      },
      "↻ 刷新"
    )
  );
  if (doc.resources && doc.resources.length) {
    actions.append(
      el(
        "button",
        {
          className: "btn",
          attrs: { type: "button" },
          on: {
            click: () =>
              copyText(doc.resources.map((resource) => resource.url).join("\n")),
          },
        },
        "复制全部下载链接"
      )
    );
  }
  header.append(actions);
  return header;
}

function firstRunTip() {
  if (!state.config || state.config.showFirstRunTip === false) return null;
  try {
    if (localStorage.getItem("openlib-tip-dismissed") === "1") return null;
  } catch {
    /* ignore */
  }
  const notice = el("div", { className: "notice notice-warn" });
  notice.append(el("span", { className: "notice-icon", text: "i" }));
  notice.append(
    el(
      "div",
      {},
      el("p", {
        text:
          "下载由浏览器直接访问官方接口。首次点击可能经过 CDN 安全校验，页面短暂空白后文件会自动开始；若浏览器询问是否允许下载，请选择允许。",
      })
    )
  );
  notice.append(
    el(
      "button",
      {
        className: "dismiss",
        attrs: { type: "button" },
        on: {
          click: () => {
            try {
              localStorage.setItem("openlib-tip-dismissed", "1");
            } catch {
              /* ignore */
            }
            notice.remove();
          },
        },
      },
      "知道了"
    )
  );
  return notice;
}

function warningNotice(text, kind = "notice-warn") {
  return el(
    "div",
    { className: "notice " + kind },
    el("span", { className: "notice-icon", text: "!" }),
    el("div", {}, el("p", { text }))
  );
}

function resourceCard(resource) {
  const card = el("article", { className: "resource" });
  card.append(el("div", { className: "resource-icon", attrs: { "aria-hidden": "true" }, text: "文件" }));

  const body = el("div", { className: "resource-body" });
  body.append(el("h4", { className: "resource-title", text: resource.title }));

  const meta = el("div", { className: "meta-row" });
  const metadata = resource.meta || {};
  for (const [label, values] of Object.entries(metadata)) {
    if (!Array.isArray(values) || !values.length) continue;
    const chip = el("span", { className: "meta-chip" });
    chip.append(el("span", { className: "meta-label", text: label }));
    chip.append(el("span", { className: "meta-value", text: values.join("、") }));
    meta.append(chip);
  }
  if (resource.contributors && resource.contributors.length) {
    const chip = el("span", { className: "meta-chip" });
    chip.append(el("span", { className: "meta-label", text: "贡献" }));
    chip.append(el("span", { className: "meta-value", text: resource.contributors.join("、") }));
    meta.append(chip);
  }
  if (resource.key) {
    meta.append(
      el("span", {
        className: "meta-chip key-chip",
        text: "key " + resource.key,
        attrs: { title: "官方文件 key（不透明随机串）" },
      })
    );
  }
  if (meta.childNodes.length) body.append(meta);
  card.append(body);

  const actions = el("div", { className: "resource-actions" });
  const url = safeHttpUrl(resource.url);
  if (url) {
    actions.append(
      el(
        "a",
        {
          className: "btn btn-primary btn-small",
          text: "下载",
          attrs: {
            href: url,
            target: "_blank",
            rel: "noopener noreferrer",
            title: "打开官方下载链接",
          },
          on: {
            click: () => toast("正在打开官方下载链接…"),
          },
        }
      )
    );
  }
  actions.append(
    el(
      "button",
      {
        className: "icon-action",
        text: "⧉",
        attrs: { type: "button", title: "复制下载链接", "aria-label": "复制下载链接" },
        on: { click: () => copyText(resource.url) },
      }
    )
  );
  card.append(actions);
  return card;
}

function externalCard(resource) {
  const card = el("article", { className: "resource" });
  card.append(el("div", { className: "resource-icon external", attrs: { "aria-hidden": "true" }, text: "链接" }));
  const body = el("div", { className: "resource-body" });
  body.append(el("h4", { className: "resource-title", text: resource.title }));
  const host = hostOf(resource.url);
  if (host) {
    body.append(el("span", { className: "host-label", text: host }));
  }
  if (resource.contributors && resource.contributors.length) {
    const meta = el("div", { className: "meta-row" });
    const chip = el("span", { className: "meta-chip" });
    chip.append(el("span", { className: "meta-label", text: "推荐" }));
    chip.append(el("span", { className: "meta-value", text: resource.contributors.join("、") }));
    meta.append(chip);
    body.append(meta);
  }
  card.append(body);

  const actions = el("div", { className: "resource-actions" });
  const url = safeHttpUrl(resource.url);
  if (url) {
    actions.append(
      el(
        "a",
        {
          className: "btn btn-small",
          text: "打开 ↗",
          attrs: { href: url, target: "_blank", rel: "noopener noreferrer" },
        }
      )
    );
  }
  card.append(actions);
  return card;
}

function renderDoc(doc) {
  const item = state.currentItem;
  const header = docHeader(doc, item);
  const body = el("div", { className: "doc-body" });
  const resources = Array.isArray(doc.resources) ? doc.resources : [];
  const externals = Array.isArray(doc.externals) ? doc.externals : [];

  const tip = resources.length ? firstRunTip() : null;
  if (tip) body.append(tip);
  if (doc.warning) body.append(warningNotice(doc.warning));
  if (doc.stale && !doc.warning) {
    body.append(warningNotice("当前展示的是缓存内容，可能不是最新。"));
  }

  if (!resources.length) {
    const empty = el("section", { className: "panel empty-state" });
    empty.append(el("div", { className: "empty-icon", attrs: { "aria-hidden": "true" }, text: "∅" }));
    if (doc.placeholder) {
      empty.append(el("h3", { text: "官方页面还是占位页" }));
      empty.append(
        el("p", {
          text:
            "该课程页目前只包含 placeholder，尚未填写教材、课件或试卷。可以过一段时间再来，或通过官方上传表单贡献资源。",
        })
      );
    } else if (doc.tiny) {
      empty.append(el("h3", { text: "暂未发现可下载文件" }));
      empty.append(
        el("p", {
          text: "这个页面的内容较少，没有匹配到当前下载规则的链接。可以打开官方页面查看最新内容。",
        })
      );
    } else {
      empty.append(el("h3", { text: "这个页面没有文件链接" }));
      empty.append(
        el("p", {
          text: "页面存在，但其中没有符合下载规则的链接。相关链接通常会显示在下方。",
        })
      );
    }
    const actions = el("div", { className: "panel-actions" });
    const official = safeHttpUrl(doc.officialUrl);
    if (official) actions.append(linkButton("打开官方页面 ↗", official));
    const upload = safeHttpUrl(doc.uploadFormUrl);
    if (upload) actions.append(linkButton("贡献资源 ↗", upload, "btn"));
    empty.append(actions);
    body.append(empty);
  } else {
    const groups = new Map();
    for (const resource of resources) {
      const groupPath = Array.isArray(resource.group) ? resource.group : [];
      const key = (resource.section || "") + "\u0000" + groupPath.join(" / ");
      if (!groups.has(key)) {
        groups.set(key, {
          section: resource.section || "",
          groupPath,
          items: [],
        });
      }
      groups.get(key).items.push(resource);
    }

    for (const group of groups.values()) {
      const wrapper = el("section", { className: "group" });
      const head = el("div", { className: "section-head" });
      if (group.section) head.append(el("span", { className: "code-badge", text: group.section }));
      head.append(
        el("h3", { text: group.groupPath.length ? group.groupPath.join(" / ") : "资源" })
      );
      head.append(el("span", { className: "count", text: `· ${group.items.length}` }));
      wrapper.append(head);
      const list = el("div", { className: "resource-list" });
      for (const resource of group.items) list.append(resourceCard(resource));
      wrapper.append(list);
      body.append(wrapper);
    }
  }

  if (externals.length) {
    const section = el("section", { className: "doc-section" });
    const head = el("div", { className: "section-head" });
    head.append(el("h3", { text: "相关链接" }));
    head.append(el("span", { className: "count", text: `· ${externals.length}` }));
    section.append(head);
    const list = el("div", { className: "resource-list external-list" });
    for (const resource of externals) list.append(externalCard(resource));
    section.append(list);
    body.append(section);
  }

  const footer = el("footer", { className: "doc-footer" });
  footer.append(
    el("p", {
      text:
        "下载链接指向官方接口 api.cqu-openlib.cn，文件不经过本工具。若链接失效或页面内容有误，请以官方页面为准。",
    })
  );
  footer.append(
    el("p", {
      text:
        "本工具与重庆大学及 CQU-openlib 运维组无隶属关系，仅索引站点公开 Markdown 中的链接；不提供账号、不绕过登录或验证。",
    })
  );
  body.append(footer);

  els.main.replaceChildren(header, body);
  document.title = `${doc.title || "资源"} · CQU-openlib 下载助手`;
  els.main.scrollTop = 0;
}

function renderDocError(item, message) {
  const header = el("section", { className: "doc-header" });
  header.append(el("p", { className: "eyebrow", text: (item && item.sectionLabel) || "页面" }));
  header.append(el("h2", { text: (item && item.title) || "加载失败" }));
  const body = el("div", { className: "doc-body" });
  body.append(warningNotice(message, "notice-danger"));
  const panel = el("section", { className: "panel" });
  panel.append(el("h3", { text: "可以尝试" }));
  panel.append(
    el("p", {
      text:
        "检查网络是否能访问 cqu-openlib.cn；如果站点调整了 Markdown 镜像路径，请修改 src/lib/config.js 中的 docMirrorTemplate。",
    })
  );
  const actions = el("div", { className: "panel-actions" });
  actions.append(
    el(
      "button",
      {
        className: "btn",
        attrs: { type: "button" },
        on: { click: () => selectItem(state.currentItem, { fromHash: true, force: true }) },
      },
      "重试"
    )
  );
  const base = ((state.config && state.config.siteBaseUrl) || "https://cqu-openlib.cn").replace(/\/+$/, "");
  const official = safeHttpUrl(base + (item ? item.path : ""));
  if (official) actions.append(linkButton("打开官方页面 ↗", official));
  panel.append(actions);
  body.append(panel);
  els.main.replaceChildren(header, body);
  document.title = "加载失败 · CQU-openlib 下载助手";
}

function welcomeSteps() {
  const steps = el("ol", { className: "steps" });
  const data = [
    ["1", "搜索或浏览", "在左侧按课程名、课程号搜索；也可以按板块浏览。"],
    ["2", "读取公开页面", "工具读取官方的 Markdown 镜像，整理文件与相关信息。"],
    ["3", "点击下载", "浏览器直接访问官方接口，文件不经过本工具。"],
  ];
  for (const [num, title, text] of data) {
    const li = el("li");
    li.append(el("span", { className: "step-num", text: num }));
    li.append(el("h3", { text: title }));
    li.append(el("p", { text }));
    steps.append(li);
  }
  return steps;
}

function renderWelcome() {
  const hero = el("section", { className: "hero" });
  hero.append(el("p", { className: "eyebrow", text: "CQU-openlib · 公开资源" }));
  hero.append(el("h2", { text: "打个课程名，直接拿下载链接" }));
  hero.append(
    el("p", {
      className: "lede",
      text:
        "在左侧搜索框输入课程名、课程号、书名、作者或出版社，结果会直接列出能下载的文件，每行右边就是“下载”。" +
        "不用先找到课程再点进去，也不用去原站点一层层翻。",
    })
  );
  const badges = el("div", { className: "hero-badges" });
  badges.append(el("span", { className: "pill", text: "无需登录 / 无鉴权" }));
  badges.append(el("span", { className: "pill", text: "公开访问 · 无需安装" }));
  badges.append(el("span", { className: "pill", text: "不代理、不存储文件" }));
  hero.append(badges);
  hero.append(welcomeSteps());

  const actions = el("div", { className: "panel-actions" });
  actions.append(
    el(
      "button",
      {
        className: "btn btn-primary",
        attrs: { type: "button" },
        on: {
          click: () => {
            if (window.innerWidth <= 840) openSidebar();
            els.search.focus();
            els.search.select();
          },
        },
      },
      "开始搜索"
    )
  );
  actions.append(
    el(
      "button",
      {
        className: "btn",
        attrs: { type: "button" },
        on: { click: openRules },
      },
      "查看链接规则"
    )
  );
  hero.append(actions);

  const status = el("section", { className: "panel" });
  status.append(el("h3", { text: "索引已就绪" }));
  status.append(
    el("p", {
      text: state.items.length
        ? `已加载 ${state.items.length} 个页面条目，覆盖 ${state.sections.length} 个板块。站点索引生成于 ${formatDateTime(state.nav && state.nav.generatedAt)}。`
        : "索引暂无条目，请检查网络后重试。",
    })
  );
  const statusActions = el("div", { className: "panel-actions" });
  statusActions.append(
    el(
      "button",
      {
        className: "btn",
        attrs: { type: "button" },
        on: { click: () => loadNav(true) },
      },
      "刷新索引"
    )
  );
  if (state.nav && state.nav.sourceUrl) {
    const source = safeHttpUrl(state.nav.sourceUrl);
    if (source) statusActions.append(linkButton("查看 nav-index.json ↗", source));
  }
  status.append(statusActions);

  const rules = el("section", { className: "panel" });
  rules.append(el("h3", { text: "链接是怎么生成的？" }));
  rules.append(
    el("p", {
      text:
        "官方文件链接不是由课程名计算出来的：key 是随机的 12 位不透明字符串，只能从页面正文中发现。因此本工具采用“读取公开 Markdown → 提取链接”的方式，并把匹配规则放在 config.js 里，站点改版时可调整。",
    })
  );
  const grid = el("dl", { className: "rule-grid" });
  const rows = [
    ["页面", "https://cqu-openlib.cn/course/<课程名>"],
    ["纯文本镜像", "<页面路径>.md"],
    ["文件接口", "https://api.cqu-openlib.cn/file?key=<不透明ID>"],
    ["解析方式", "正则匹配 Markdown 链接（可配置）"],
  ];
  for (const [label, value] of rows) {
    grid.append(el("dt", { text: label }));
    const dd = el("dd");
    dd.append(el("code", { text: value }));
    grid.append(dd);
  }
  rules.append(grid);
  rules.append(
    el("p", {
      className: "muted",
      text:
        "首次下载可能经过官方 CDN 的安全校验；这是站点自身的防护，本工具不会在服务端绕过它。",
    })
  );
  const rulesActions = el("div", { className: "panel-actions" });
  rulesActions.append(
    el(
      "button",
      {
        className: "btn",
        attrs: { type: "button" },
        on: { click: openRules },
      },
      "查看完整配置"
    )
  );
  rules.append(rulesActions);

  els.main.replaceChildren(hero, status, rules);
  document.title = "CQU-openlib 下载助手";
}

function renderNavError() {
  const message = state.navError || "未知错误";
  els.count.textContent = "索引加载失败";
  els.clear.hidden = true;
  const empty = el("div", { className: "list-empty" });
  empty.append(el("strong", { text: "索引加载失败" }));
  empty.append(el("span", { text: message }));
  empty.append(
    el(
      "button",
      {
        className: "more-btn",
        attrs: { type: "button" },
        on: { click: () => loadNav(true) },
      },
      "重试"
    )
  );
  els.list.replaceChildren(empty);

  const card = el("section", { className: "panel" });
  card.append(el("h3", { text: "无法读取站点索引" }));
  card.append(el("p", { text: message }));
  card.append(
    el("p", {
      className: "muted",
      text:
        "请确认网络可访问 cqu-openlib.cn；若位于会重置 TLS 1.3 的网络，工具会自动回退到 TLS 1.2。也可以直接打开官方页面浏览。",
    })
  );
  const actions = el("div", { className: "panel-actions" });
  actions.append(
    el(
      "button",
      {
        className: "btn btn-primary",
        attrs: { type: "button" },
        on: { click: () => loadNav(true) },
      },
      "重试"
    )
  );
  actions.append(linkButton("打开官方站点 ↗", "https://cqu-openlib.cn/"));
  card.append(actions);
  els.main.replaceChildren(card);
}

/* --------------------------------------------------------------- selection */

async function selectItem(item, options = {}) {
  if (!item) return;
  const same = state.currentPath === item.path;
  if (same && !options.force && (state.docLoading || state.doc)) {
    if (!options.fromHash) setHash(item.path, options.replaceHash);
    return;
  }

  state.currentPath = item.path;
  state.currentItem = item;
  state.doc = null;
  state.docError = null;
  state.docLoading = true;
  state.requestId += 1;
  state.view = "doc";
  const requestId = state.requestId;

  if (!options.fromHash) setHash(item.path, options.replaceHash);
  closeSidebar();
  ensureVisible(item);
  updateActive();
  const activeButton = els.list.querySelector(".course-item.active");
  if (activeButton && typeof activeButton.scrollIntoView === "function") {
    activeButton.scrollIntoView({ block: "nearest" });
  }
  renderDocLoading(item);

  const url =
    "/api/doc?path=" +
    encodeURIComponent(item.path) +
    (options.force ? "&refresh=1" : "");

  try {
    const doc = await api(url);
    if (requestId !== state.requestId) return;
    state.doc = doc;
    state.docLoading = false;
    renderDoc(doc);
  } catch (error) {
    if (requestId !== state.requestId) return;
    state.docLoading = false;
    state.docError = error.message || String(error);
    renderDocError(item, state.docError);
  }
}

async function loadNav(force = false) {
  state.navError = null;
  els.list.replaceChildren(skeletonList());
  els.count.textContent = "正在加载站点索引…";
  els.chips.replaceChildren();
  try {
    const nav = await api("/api/nav" + (force ? "?refresh=1" : ""));
    state.nav = nav;
    state.items = Array.isArray(nav.items) ? nav.items : [];
    state.sections = Array.isArray(nav.sections) ? nav.sections : [];
    state.navError = null;
    state.limit = 80;
    buildFileIndex();
    renderChips();
    renderList();
    const target = itemFromHash();
    if (target) {
      selectItem(target, { fromHash: true, replaceHash: true });
    } else {
      renderWelcome();
    }
    if (location.hash === "#rules") openRules();
  } catch (error) {
    state.navError = error.message || String(error);
    renderNavError();
  }
}

/* ----------------------------------------------------------------- dialog */

function openRules() {
  const config = state.config;
  els.dialogContent.replaceChildren();
  if (!config) {
    els.dialogContent.append(el("p", { className: "muted", text: "配置尚未加载。" }));
  } else {
    const sections = Array.isArray(config.allowedSections) ? config.allowedSections : [];
    const downloadable = Array.isArray(config.downloadLinkPatterns)
      ? config.downloadLinkPatterns
      : [];
    els.dialogContent.append(el("h3", { text: "站点与路径" }));
    const basics = el("dl", { className: "rule-grid" });
    const rows = [
      ["站点", config.siteBaseUrl || "-"],
      ["导航索引", config.navIndexPath || "-"],
      ["Markdown 模板", config.docMirrorTemplate || "-"],
      ["允许板块", sections.length ? sections.join("  ") : "-"],
      ["请求间隔", config.requestDelayMs == null ? "-" : `${config.requestDelayMs} ms`],
      ["缓存 TTL", config.cacheTtlSeconds == null ? "-" : `${config.cacheTtlSeconds} 秒`],
    ];
    for (const [label, value] of rows) {
      basics.append(el("dt", { text: label }));
      const dd = el("dd");
      dd.append(el("code", { text: String(value) }));
      basics.append(dd);
    }
    els.dialogContent.append(basics);

    els.dialogContent.append(el("h3", { text: "下载匹配规则" }));
    const patterns = el("dl", { className: "rule-grid" });
    patterns.append(el("dt", { text: "下载链接正则" }));
    const patternDd = el("dd");
    if (downloadable.length) {
      for (const pattern of downloadable) {
        patternDd.append(el("code", { text: pattern }));
        patternDd.append(el("br"));
      }
    } else {
      patternDd.append(el("span", { className: "muted", text: "（配置不可用）" }));
    }
    patterns.append(patternDd);
    patterns.append(el("dt", { text: "key 提取正则" }));
    const keyDd = el("dd");
    keyDd.append(el("code", { text: config.fileKeyPattern || "-" }));
    patterns.append(keyDd);
    patterns.append(el("dt", { text: "TLS 模式" }));
    const tlsDd = el("dd");
    tlsDd.append(el("code", { text: config.tlsMode || "auto" }));
    patterns.append(tlsDd);
    patterns.append(el("dt", { text: "下载方式" }));
    const modeDd = el("dd");
    modeDd.append(el("code", { text: "浏览器直连官方接口（工具不代理文件）" }));
    patterns.append(modeDd);
    els.dialogContent.append(patterns);

    els.dialogContent.append(el("h3", { text: "为什么 key 不能直接算出来？" }));
    els.dialogContent.append(
      el("p", {
        className: "muted",
        text:
          "抽样检查显示，key 是 12 位、以 i 开头的 base62 随机串，和课程名、课程号都没有可推导关系；同一个课程每次可能对应多个不同 key。唯一可靠来源是页面正文里的 Markdown 链接。若站点以后更换了文件域名或参数名，只需修改 src/lib/config.js 中的 downloadLinkPatterns。",
      })
    );
    els.dialogContent.append(el("h3", { text: "下载流程" }));
    els.dialogContent.append(
      el("p", {
        className: "muted",
        text:
          "本工具只向 cqu-openlib.cn 请求导航索引和 .md 页面；文件下载请求由你的浏览器直接发往 api.cqu-openlib.cn，再跳转到官方文件存储。工具不会保存、转存或代理文件，也不会绕过站点的 CDN 校验。",
      })
    );
  }
  if (typeof els.dialog.showModal === "function") {
    els.dialog.showModal();
  } else {
    els.dialog.setAttribute("open", "");
  }
}

function closeRules() {
  if (typeof els.dialog.close === "function") {
    els.dialog.close();
  } else {
    els.dialog.removeAttribute("open");
  }
}

/* ---------------------------------------------------------------- sidebar */

function openSidebar() {
  document.body.classList.add("sidebar-open");
  els.backdrop.hidden = false;
  els.menu.setAttribute("aria-expanded", "true");
}

function closeSidebar() {
  document.body.classList.remove("sidebar-open");
  els.backdrop.hidden = true;
  els.menu.setAttribute("aria-expanded", "false");
}

/* ------------------------------------------------------------------ events */

function bindEvents() {
  els.theme.addEventListener("click", toggleTheme);
  if (els.refresh) {
    els.refresh.addEventListener("click", () => checkForUpdates({ manual: true }));
  }
  els.rulesBtn.addEventListener("click", openRules);
  els.dialogClose.addEventListener("click", closeRules);
  els.dialog.addEventListener("click", (event) => {
    if (event.target === els.dialog) closeRules();
  });
  els.menu.addEventListener("click", () => {
    if (document.body.classList.contains("sidebar-open")) closeSidebar();
    else openSidebar();
  });
  els.backdrop.addEventListener("click", closeSidebar);

  let searchTimer = null;
  els.search.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.query = els.search.value.trim();
      state.limit = 80;
      renderList();
      if (state.query) {
        renderSearchView(state.query);
      } else {
        restoreMain();
      }
    }, 80);
  });
  els.search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      // 已经实时在看结果了，回车不跳转，交给下面的下载按钮。
      event.preventDefault();
      state.query = els.search.value.trim();
      if (state.query) renderSearchView(state.query);
      else restoreMain();
    } else if (event.key === "Escape") {
      els.search.value = "";
      state.query = "";
      state.limit = 80;
      renderList();
      restoreMain();
    }
  });
  els.clear.addEventListener("click", () => {
    state.section = "all";
    state.query = "";
    state.limit = 80;
    els.search.value = "";
    renderChips();
    renderList();
    restoreMain();
    els.search.focus();
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if (event.key === "/" && !typing && !els.dialog.open) {
      event.preventDefault();
      if (window.innerWidth <= 840) openSidebar();
      els.search.focus();
      els.search.select();
    }
    if (event.key === "Escape" && !els.dialog.open) {
      closeSidebar();
    }
  });

  window.addEventListener("hashchange", () => {
    if (location.hash === "#rules") {
      openRules();
      return;
    }
    const item = itemFromHash();
    if (!item) {
      state.currentPath = null;
      state.currentItem = null;
      state.doc = null;
      updateActive();
      renderWelcome();
      return;
    }
    if (item.path === state.currentPath) return;
    selectItem(item, { fromHash: true });
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 840) closeSidebar();
  });
}

/* -------------------------------------------------------------------- init */

async function init() {
  initTheme();
  bindEvents();

  try {
    state.config = await api("/api/config");
  } catch {
    state.config = {
      showFirstRunTip: true,
      siteBaseUrl: "https://cqu-openlib.cn",
      navIndexPath: "/nav-index.json",
      docMirrorTemplate: "{path}.md",
      allowedSections: [],
      downloadLinkPatterns: [],
      fileKeyPattern: "",
      tlsMode: "auto",
      cacheTtlSeconds: null,
      requestDelayMs: null,
    };
  }

  // 先用上次同步下来的数据顶上去，这样断网、镜像挂了都还是最新的。
  const restored = restoreSyncedData();

  await loadNav();
  updateSyncUi();
  if (restored && state.query) renderSearchView(state.query);

  // 联网检查放最后：界面必须先能用，再谈更新。
  scheduleAutoSync();
}

init();
