# 重大课程资料速查

搜一门课，直接出下载链接。不用登录、不用一层层点开课程页、不用装 Python。

数据来自 [CQU-openlib](https://cqu-openlib.cn/)（重庆大学开源资料站）的公开页面，工具只做**索引和跳转**：不镜像文件、不绕过任何验证、不碰需要登录的内容。

```
搜索框输入「高等数学」 → 48 个文件 + 下载按钮，一步到位
```

> 与重庆大学、CQU-openlib 运维组均无隶属关系。只索引站点公开页面里的链接，不提供账号、不绕过验证、不代理或转存文件。

---

## 三种用法，挑一个

| 用法 | 适合谁 | 需要什么 | 数据怎么更新 |
|---|---|---|---|
| **① 打开网址** | 大多数人，手机也行 | 一个能打开的链接 | 打开即最新（服务器上的文件每天重建） |
| **② 下载单文件** | 想离线、想存着、想发给同学 | 一个 1.3 MB 的 `.html` | 自动：打开时联网比对，静默更新 |
| **③ 自己部署** | 想改、想长期维护 | GitHub 账号 | 每天自动跑一次 GitHub Actions |

### ① 在线版

直接打开：

```
https://danta-cqu.github.io/cqu-openlib-helper/
```

手机、电脑、平板都一样，不需要注册、不需要下载任何文件。打开就是最新数据（服务器上的数据每天自动重建）。

> 如果你 fork 了这个项目自己部署，地址会变成 `https://<你的用户名>.github.io/<仓库名>/`，见下方「部署」。

### ② 单文件版

Release 里的 `CQU-openlib离线版.html`，双击即用：

- 所有数据都嵌在这一个文件里，不依赖同目录任何文件
- 打开 1.5 秒后自动比对版本，有新数据就地替换，**不用重新下载文件**
- 上次同步的数据存在浏览器本地，断网重开也还是最新的
- 手机能存但不能直接打开（iOS 限制），手机请用在线版

### ③ 自己部署

```bash
npm install
npm run build:nav      # 取课程目录（1 个请求）
npm run fetch          # 抓全部课程页（约 16 分钟、4843 个请求）
npm run build:data     # 生成 bundle.js / latest.json / nav-lite.json / version.json
npm run build:html     # 生成单文件版
```

只想更新一部分（推荐）：

```bash
node scripts/fetch-all.mjs --shard=2/7   # 只抓第 2 片，约 690 个请求
node scripts/build-bundle.mjs            # 与上一版合并，未抓到的课程保持原样
```

---

## 数据是怎么保持最新的

源站**没有任何 CORS 头**（`nav-index.json` 和 `{path}.md` 都没有），浏览器在 `file://` 下读不到它的响应。所以「自动更新」不是直接读源站，而是：

```
源站  ──每天──▶  GitHub Actions  ──▶  data 分支  ──▶  jsDelivr  ──▶  你的页面
```

### 服务端：每天抓一片

全站 4843 个课程页，一次抓完要 16 分钟、4843 次请求。天天这么干是爬虫行为，对学校站点不礼貌，所以按天数轮流分片：

```
今天抓 index % 7 == 3 的那些页面  →  约 690 个请求  →  7 天覆盖全站
```

- 抓到的**合并**进上一版数据，没抓到的原样保留（不会被误删）
- 单页失败**不删数据**，只记一次失败，下次再试
- 源站撤下的资源会被正确移除（页面变回空占位即视为下架）

最迟一周，任何新上传的资料都会出现在所有人的页面里。

### 客户端：三道闸门

每次自动检查最多发三个请求，越往后体积越大、概率越低：

| 顺序 | 文件 | 大小 | 什么时候才继续 |
|---|---|---|---|
| 1 | `version.json` | 136 B | 时间戳比本地新 |
| 2 | `nav-lite.json` | 840 KB | 只有课程目录变了才拉 |
| 3 | `latest.json` | 350 KB | 只有资料变了才拉 |

- **打开 1.5 秒后**检查一次（先让界面能用，别挡路）
- 之后**每小时看一次表**，距上次检查不足 30 分钟不发请求
- **切回标签页**时补查
- 检查失败**静默降级**，界面照常用；只有手动点「立即检查更新」才说明原因

### 镜像地址

`src/lib/config.js` 的 `sync.mirrors` 是一个目录数组，按顺序尝试，第一个能通就用它：

```js
mirrors: ["https://cdn.jsdelivr.net/gh/<用户>/<仓库>@data/offline/data/"]
```

CI 里由环境变量自动填，不用手改：

```yaml
env:
  OPENLIB_MIRROR: https://cdn.jsdelivr.net/gh/${{ github.repository }}@data/offline/data/
```

留空就是纯离线版。界面上也能临时改（左侧「自动更新：未配置数据源」→ 粘地址），存在浏览器本地，不用重新打包。

---

## 部署

### GitHub Pages（推荐，免费）

1. 建仓库，把代码推上去（`.gitignore` 已排除生成产物）
2. **Settings → Pages → Source 选「GitHub Actions」**
3. **Actions → 同步课程数据 → Run workflow** 手动跑一次，约 3～5 分钟
4. 网址是 `https://<用户名>.github.io/<仓库>/`

之后每天北京时间 02:17 自动跑：抓数据 → 推 `data` 分支 → 重新部署 Pages → 主动通知 jsDelivr 刷新缓存。

> 为什么数据单独放 `data` 分支：每次同步都会重写约 2.4 MB 的 JSON，直接提交到主分支，一年能塞几百 MB 进 git 历史。`data` 分支每次强制推送、只留最新一版，仓库始终很小。

### 其他静态托管

`offline/` 就是完整的站点根目录，全是相对路径，直接丢上去即可：

- **Cloudflare Pages / EdgeOne Pages / Netlify**：构建命令 `npm run build`，输出目录 `offline`
- **任意对象存储**：把 `offline/` 传上去，首页设为 `index.html`

部署在同域名下（不是 `file://`）时，页面会**优先读同源的 `data/version.json`**，连跨域都不需要。

### Cloudflare Worker 版（可选，海外可用）

`src/index.js` + `wrangler.jsonc` 是另一套服务端实现：实时抓源站、带缓存和安全头，`npm run deploy` 部署。
注意：`*.workers.dev` 在国内被 DNS 污染，**不要拿它发给国内同学**，只适合海外访问或绑自有域名。

---

## 目录

```
.
├─ .github/workflows/sync.yml   每天抓取 → 推 data 分支 → 部署 Pages
├─ src/                         解析与规则（Worker 版入口也在 src/index.js）
│  └─ lib/
│     ├─ config.js              全部可调项：站点、抓取、同步
│     ├─ rules.js               链接与元数据正则
│     ├─ parse.js               Markdown / 导航索引解析
│     ├─ paths.js               路径校验（防穿越、防跨板块）
│     └─ fetch.js               上游抓取（超时、重试、大小上限）
├─ scripts/
│  ├─ build-nav.mjs             课程目录 → public/data/nav.json
│  ├─ fetch-all.mjs             抓课程页（支持 --shard=i/n 增量）
│  ├─ build-bundle.mjs          合并 → 四个数据文件
│  └─ build-standalone.mjs      单文件版（数据 + 样式 + 脚本全内联）
├─ offline/                     离线版与静态站点根目录
│  ├─ index.html
│  ├─ static/                   app.js、styles.css
│  └─ data/                     生成物，不进主分支
├─ public/                      Worker 版静态资源
└─ 安装到本机.bat               把单文件版装到固定位置 + 桌面快捷方式
```

---

## 已知边界

**点下载会跳到学校官方地址，浏览器自己完成。** `api.cqu-openlib.cn/file?key=...` 会 302 到网盘，那一跳前面有阿里云 WAF 的 JS 挑战（页面要现场算一个 cookie）。任何工具想「代下」都得破解风控 —— 本工具不做。能做到的是把「搜课 → 进课 → 找文件 → 点下载」压成一步。

**文件 key 无法推导。** 它是随机串，唯一可靠来源是课程页正文里的链接，所以索引只能靠抓取，不能实时拼。

**4843 门课里 4521 门是空页。** 这是源站现状，不是工具漏抓：抽样 60 页有 4 页有内容（6.7%），与最终 321/4843 = 6.6% 吻合。搜到空课时界面会明确说明。

---

## 安全与合规

- 只读 `cqu-openlib.cn` 的公开页面，不绕过任何登录或验证
- 不代理、不存储文件，下载直连学校官方接口
- 页面文本一律用 `textContent` 写入，无内联脚本，CSP 默认 `default-src 'self'`
- 抓取限速 4 并发 / 每 200 ms 一个请求，失败退避重试，每天只抓 1/7 全站
- 资源版权归原作者或权利人所有。请勿用于批量镜像或商业分发。权利人若有异议，请联系站点公开邮箱 `contact@cqu-openlib.cn`

## 许可

本项目基于 [INFO-studio/CQU-openlib](https://github.com/INFO-studio/CQU-openlib) 的公开页面数据与解析规则衍生，遵循 **GPL-3.0**，见 [LICENSE](LICENSE)。数据内容版权归各原作者所有。
