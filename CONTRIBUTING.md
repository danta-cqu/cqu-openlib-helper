# 参与改进

这个项目的价值全在「准」和「省事」两件事上，改动前请先看这两条底线。

## 底线

1. **不绕过任何验证。** 源站的下载接口前面有阿里云 WAF 的 JS 挑战，破解它不在讨论范围内。工具只负责把链接找出来，下载交给浏览器。
2. **不加重源站负担。** 抓取限速 4 并发 / 每 200 ms 一个请求，每天只覆盖 1/7。想加抓取功能，先说明请求量变化。

## 本地跑起来

```bash
npm install
node scripts/build-nav.mjs          # 课程目录，1 个请求
node scripts/fetch-all.mjs --limit=60   # 先抓 60 页试试水
node scripts/build-bundle.mjs
node scripts/build-standalone.mjs
```

然后用浏览器打开 `offline/CQU-openlib离线版.html`，或起个本地服务看多文件版：

```bash
python -m http.server 8899 --directory offline
```

## 改解析规则

绝大多数「某个文件没被识别出来」的问题，改的是 `src/lib/config.js`：

- `rules.downloadLinkPatterns` —— 什么算下载链接
- `rules.fileKeyPattern` —— key 长什么样
- `site.allowedSections` —— 允许抓哪些板块

改完重跑 `build-bundle`，抽查对应课程再提 PR。请在 PR 里附上课程路径和改前改后的条目数。

## 提 PR

- 一次只做一件事，标题写清楚影响范围
- 涉及界面就贴截图（窄屏 375px 也看一眼）
- 涉及数据就写清楚：课程路径、改前 N 条、改后 M 条
- 新增依赖请说明理由，能不加就不加

## 提 Issue

- **识别错误**：课程名 + 期望看到什么 + 实际看到什么
- **数据过期**：课程名 + 源站上的更新时间
- **打不开**：什么网络、什么浏览器、截图

## 许可

提交的代码默认以 GPL-3.0 授权。
