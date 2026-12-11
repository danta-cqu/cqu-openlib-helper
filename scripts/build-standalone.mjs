/**
 * 把整个离线版压成一个 HTML 文件。
 *
 * 目的：微信/QQ 直接发一个文件过去，对方双击就能用，
 * 不用解压、不用找"哪个才是入口"、不会因为少发一个文件夹而白屏。
 */

import { readFile, writeFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const offline = join(root, "offline");

const read = (p) => readFile(p, "utf8");

const [indexHtml, css, themeInit, bundle, app] = await Promise.all([
  read(join(offline, "index.html")),
  read(join(offline, "static", "styles.css")),
  read(join(offline, "static", "theme-init.js")),
  read(join(offline, "data", "bundle.js")),
  read(join(offline, "static", "app.js")),
]);

// 数据里若出现 </script 会提前闭合脚本标签，统一转义。
const safe = (code) => code.replace(/<\/script/gi, "<\\/script");

let html = indexHtml;

html = html.replace(
  '<link rel="icon" type="image/svg+xml" href="static/favicon.svg" />',
  "",
);
html = html.replace(
  '<link rel="stylesheet" href="static/styles.css" />',
  `<style>\n${css}\n</style>`,
);
html = html.replace(
  '<script src="static/theme-init.js"></script>',
  `<script>\n${safe(themeInit)}\n</script>`,
);
html = html.replace(
  '<script src="data/bundle.js" defer></script>\n    <script src="static/app.js" defer></script>',
  `<script>\n${safe(bundle)}\n</script>\n    <script>\n${safe(app)}\n</script>`,
);

if (/src="static\/|href="static\/|src="data\//.test(html)) {
  console.error("仍有未内联的外部引用，构建中止：");
  console.error(html.match(/.{0,40}(src|href)="(static|data)\/[^"]*"/g));
  process.exit(1);
}

const out = join(offline, "CQU-openlib离线版.html");
await writeFile(out, html, "utf8");

const size = (await stat(out)).size;
console.log(`已生成单文件版：${out}`);
console.log(`体积 ${(size / 1048576).toFixed(2)} MB`);
