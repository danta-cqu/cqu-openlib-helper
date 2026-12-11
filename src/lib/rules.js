/**
 * 可配置的链接与元数据规则（由 Python 版 rules.py 移植）。
 *
 * Python 的 re 允许在模式串里写 (?m) 这样的内联标志，JS 的 RegExp 不支持，
 * 因此这里在编译阶段把内联标志提取到 flags 参数上。
 */

function compile(src, extraFlags = "") {
  let flags = extraFlags;
  let pattern = String(src);
  const inline = /^\(\?([ims]+)\)/.exec(pattern);
  if (inline) {
    for (const ch of inline[1]) {
      if (!flags.includes(ch)) flags += ch;
    }
    pattern = pattern.slice(inline[0].length);
  }
  return new RegExp(pattern, flags);
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export class Rules {
  constructor(cfg) {
    const rules = cfg.rules;

    // 只做 test，不加 g，避免 lastIndex 状态污染。
    this.downloadPatterns = rules.downloadLinkPatterns.map((p) => compile(p));
    // 需要遍历全部匹配，必须带 g。
    this.linkRe = compile(rules.markdownLinkPattern, "g");
    this.markerRe = compile(rules.metadataMarkerPattern, "g");
    this.keyRe = compile(rules.fileKeyPattern);
    this.placeholderRes = (rules.placeholderPatterns || []).map((p) =>
      compile(p),
    );

    this.labels = {};
    for (const [key, value] of Object.entries(rules.metadataLabels || {})) {
      const normalized = key.startsWith("l-") ? key.slice(2) : key;
      this.labels[normalized] = value;
    }

    this.minContentChars = Number(rules.minContentChars || 0);

    this.internalHosts = new Set();
    for (const host of rules.ignoreInternalHosts || []) {
      if (typeof host === "string" && host) {
        this.internalHosts.add(host.toLowerCase());
      }
    }
    const baseHost = hostOf(cfg.site.baseUrl);
    if (baseHost) this.internalHosts.add(baseHost);
  }

  isDownload(url) {
    return this.downloadPatterns.some((pattern) => pattern.test(url));
  }

  keyOf(url) {
    const match = this.keyRe.exec(url);
    return match ? match[1] : null;
  }

  isInternal(url) {
    const host = hostOf(url);
    return host !== "" && this.internalHosts.has(host);
  }

  isPlaceholder(text) {
    return this.placeholderRes.some((pattern) => pattern.test(text));
  }
}

/** 遍历正则的全部匹配，返回数组而不是生成器，避免跨 await 的 lastIndex 问题。 */
export function findAll(re, text) {
  const out = [];
  re.lastIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    out.push(match);
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  re.lastIndex = 0;
  return out;
}
