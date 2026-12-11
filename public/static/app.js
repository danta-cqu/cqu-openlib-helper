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
};

/* -------------------------------------------------------------------- api */

async function api(path) {
  const response = await fetch(path, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || !payload || payload.ok === false) {
    const message = (payload && payload.error) || `请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return payload.data;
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
  hero.append(el("h2", { text: "选一门课，点一下就能下载" }));
  hero.append(
    el("p", {
      className: "lede",
      text:
        "左侧是站点的公开目录。选中课程后，工具会把官方 Markdown 页面里的教材、课件、试卷等链接整理出来；点击“下载”，浏览器会直接访问官方文件接口。",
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
    }, 100);
  });
  els.search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      state.query = els.search.value.trim();
      state.limit = 80;
      const first = filteredItems()[0];
      if (first) selectItem(first);
    } else if (event.key === "Escape") {
      els.search.value = "";
      state.query = "";
      state.limit = 80;
      renderList();
    }
  });
  els.clear.addEventListener("click", () => {
    state.section = "all";
    state.query = "";
    state.limit = 80;
    els.search.value = "";
    renderChips();
    renderList();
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

  await loadNav();
}

init();
