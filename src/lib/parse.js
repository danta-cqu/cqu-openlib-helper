/**
 * 把站点公开的 Markdown 镜像与导航索引解析成前端可直接渲染的结构。
 * 由 Python 版 parse.py 逐函数移植，输出字段保持一致。
 */

import { findAll } from "./rules.js";

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*$/;
const SECTION_RE = /^\s*===+\s*(.*?)\s*$/;
const BULLET_RE = /^(\s*)[*+-]\s+(.*)$/;
const CONTRIBUTOR_RE = /@\s*(?:\[([^\]]+)\]\([^)]*\)|([^\s@，。,;；]+))/g;
const INLINE_MARKER_RE = /:[a-z0-9-]+:`([^`]*)`/g;

const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

function splitLines(text) {
  return String(text).split(/\r\n|\r|\n/);
}

function stripQuotes(value) {
  return value.replace(/^"|"$/g, "").replace(/^'|'$/g, "");
}

export function parseFrontmatter(text) {
  if (!text.startsWith("---")) return [{}, text];
  const lines = splitLines(text);
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return [{}, text];

  const data = {};
  for (const line of lines.slice(1, end)) {
    const at = line.indexOf(":");
    if (at === -1) continue;
    const key = line.slice(0, at).trim();
    const value = stripQuotes(line.slice(at + 1).trim());
    data[key] = value;
  }
  return [data, lines.slice(end + 1).join("\n")];
}

export function cleanLabel(text) {
  let value = String(text == null ? "" : text).trim();
  value = value.replace(/\{==/g, "").replace(/==\}/g, "");
  for (const token of ["**", "__", "*", "_"]) {
    if (
      value.startsWith(token) &&
      value.endsWith(token) &&
      value.length > token.length * 2
    ) {
      value = value.slice(token.length, -token.length).trim();
      break;
    }
  }
  value = value.replace(/[：:]+$/, "").trim();
  value = value.replace(/\s+/g, " ");
  return value;
}

export function cleanSection(text) {
  const value = String(text)
    .replace(INLINE_MARKER_RE, "$1")
    .trim();
  return cleanLabel(stripQuotes(value).trim());
}

function metadataOf(content, rules) {
  const result = {};
  for (const match of findAll(rules.markerRe, content)) {
    const rawName = match[1];
    const label = rules.labels[rawName] || rawName;
    const value = (match[2] || "").trim();
    if (!value) continue;
    if (!result[label]) result[label] = [];
    if (!result[label].includes(value)) result[label].push(value);
  }
  return result;
}

function contributorsOf(tail) {
  const names = [];
  CONTRIBUTOR_RE.lastIndex = 0;
  let match;
  while ((match = CONTRIBUTOR_RE.exec(tail)) !== null) {
    const name = (match[1] || match[2] || "").trim();
    if (name && !names.includes(name)) names.push(name);
    if (match.index === CONTRIBUTOR_RE.lastIndex) CONTRIBUTOR_RE.lastIndex += 1;
  }
  CONTRIBUTOR_RE.lastIndex = 0;
  return names;
}

export function parseDocument(text, path, rules, sourceUrl = "") {
  const [frontmatter, body] = parseFrontmatter(text);
  const placeholder =
    Boolean(frontmatter.placeholder) || rules.isPlaceholder(text);
  const tiny = body.trim().length < rules.minContentChars;

  let title = frontmatter.title || "";
  let headingStack = [];
  const headingsSeen = [];
  let bulletStack = [];
  let section = null;
  const resources = [];
  const externals = [];
  const seenUrls = new Set();
  let inFence = false;

  const lines = splitLines(body);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const stripped = lines[index].replace(/\s+$/, "");
    if (!stripped.trim()) continue;
    const lead = stripped.replace(/^\s+/, "");
    if (lead.startsWith("```") || lead.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const headingMatch = HEADING_RE.exec(stripped);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const heading = cleanLabel(headingMatch[2]);
      headingStack = headingStack.filter(([lvl]) => lvl < level);
      if (heading) {
        headingStack.push([level, heading]);
        headingsSeen.push(heading);
        if (level === 1 && !title) title = heading;
      }
      bulletStack = [];
      continue;
    }

    const sectionMatch = SECTION_RE.exec(stripped);
    if (sectionMatch) {
      section = cleanSection(sectionMatch[1]) || null;
      bulletStack = [];
      continue;
    }

    const bulletMatch = BULLET_RE.exec(stripped);
    if (!bulletMatch) continue;
    const indent = bulletMatch[1].replace(/\t/g, "    ").length;
    const content = bulletMatch[2].trim();

    const links = findAll(rules.linkRe, content);
    if (!links.length) {
      const label = cleanLabel(content);
      if (label) {
        bulletStack = bulletStack.filter(([i]) => i < indent);
        bulletStack.push([indent, label]);
      }
      continue;
    }

    const ancestors = bulletStack
      .filter(([i]) => i < indent)
      .map(([, t]) => t);
    const meta = metadataOf(content, rules);
    const lastLink = links[links.length - 1];
    const tail = content.slice(lastLink.index + lastLink[0].length);
    const contributors = contributorsOf(tail);
    const heading = headingStack.length
      ? headingStack[headingStack.length - 1][1]
      : null;

    for (const link of links) {
      const linkText = cleanLabel(link[1]) || "未命名";
      const url = (link[2] || "").trim();
      if (seenUrls.has(url)) continue;

      if (rules.isDownload(url)) {
        seenUrls.add(url);
        resources.push({
          title: linkText,
          url,
          type: "file",
          key: rules.keyOf(url),
          section,
          heading,
          group: [...ancestors],
          meta,
          contributors,
          line: lineNumber,
        });
      } else if (!rules.isInternal(url)) {
        seenUrls.add(url);
        externals.push({
          title: linkText,
          url,
          type: "external",
          section,
          heading,
          group: [...ancestors],
          contributors,
          line: lineNumber,
        });
      }
    }

    const firstTitle = cleanLabel(links[0][1]);
    if (firstTitle) {
      bulletStack = bulletStack.filter(([i]) => i < indent);
      bulletStack.push([indent, firstTitle]);
    }
  }

  if (!title) {
    const parts = path.replace(/\/+$/, "").split("/");
    title = parts[parts.length - 1] || path;
  }

  return {
    path,
    title,
    updated: frontmatter.updated || null,
    placeholder,
    tiny,
    hasContent: Boolean(resources.length || externals.length),
    headings: headingsSeen,
    resources,
    externals,
    stats: { files: resources.length, externals: externals.length },
    sourceUrl,
    parsedAt: isoNow(),
  };
}

export function flattenNav(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.sections)) {
    throw new Error("导航索引格式不正确：缺少 sections 数组");
  }

  const sections = [];
  const items = [];
  const seenPaths = new Set();
  let dropped = 0;

  const walk = (nodes, section, crumbs) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== "object" || Array.isArray(node)) {
        dropped += 1;
        continue;
      }
      const title = String(node.title || "").trim();
      const path = String(node.path || "").trim();
      if (path.startsWith("/") && !seenPaths.has(path)) {
        seenPaths.add(path);
        const codes = Array.isArray(node.codes) ? node.codes.map(String) : [];
        items.push({
          path,
          title: title || path.split("/").pop(),
          codes,
          letter: String(node.letter || ""),
          section: section.id,
          sectionLabel: section.label,
          breadcrumb: [...crumbs],
        });
      }
      if (Array.isArray(node.children)) {
        walk(node.children, section, title ? [...crumbs, title] : crumbs);
      }
    }
  };

  for (const rawSection of raw.sections) {
    if (!rawSection || typeof rawSection !== "object") continue;
    const section = {
      id: String(rawSection.id || ""),
      label: String(rawSection.label || ""),
      path: String(rawSection.path || ""),
    };
    if (!section.id || !section.label) continue;
    sections.push(section);
    walk(rawSection.tree, section, []);
  }

  return {
    generatedAt: raw.generatedAt || null,
    sections,
    items,
    count: items.length,
    dropped,
    flattenedAt: isoNow(),
  };
}
