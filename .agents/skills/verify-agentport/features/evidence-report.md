# 自包含零 CDN HTML 证据报告

## Sub-features

- 一键生成单文件自包含 CNB 易懂多标签 HTML 可视化验收与决策报告（`agentport report --run <file> --out <file> [--meta <file>] [--title <text>] [--json]`）：兼容裸 `EvalRunSummary` JSON 与包装 `{ summary: EvalRunSummary }` 报告格式。
- 三标签分层体验（`role="tablist"`）：Tab 0「一眼看懂：结果、视频与待决」呈现一句话结论蓝框、最多 4 张大白话摘要数字卡、内嵌 `<video controls>` 演示视频与可点击章节时间点、红绿并排修前/修后对照（共享原生 `<dialog id="ap-lightbox">` 放大）、待拍板编号卡、五列问题与决策表（`编号与问题`、`实测客观评级`、`证据形态`、`核心实测数字`、`决策建议`），以及独立的「验证到什么程度 / 还没覆盖」「这次没动，等你以后定」「本轮自主决策日志」表；Tab 1「第 0 章 基础概念（多图少字）」内嵌 4 层证据金字塔与三件套分工 SVG 图解；Tab 2「技术明细（原始运行、轨迹与代码）」收纳已验证达标表、交互式实测对照表与抽屉（`id="ap-report-data"`）、补充截图与改动文件清单。
- 安全与离线硬约束：零外部 CDN/字体外链、全量 HTML/JSON-in-script XSS 转义、拦截 `javascript:` 与外链视频地址、清洗自定义 SVG 脚本与事件属性、对全文强制执行出站二次 DLP 脱敏。

源码入口：`packages/cli/src/report.ts`、`packages/eval/src/report-html.ts`、`packages/eval/src/store.ts`、`packages/cli/src/index.ts`。

## How to get to it (user POV)

1. 取得一份来自 `agentport eval` 或 `~/.agentport/eval-runs/*.json` 的评测结果 JSON。
2. （可选）准备一份 `--meta <meta.json>`，补充人工核验条目（`verifications`）、定制问题列表（`issues`）、KPI 卡片或本地 PNG/JPEG/WebP/GIF 截图路径（`screenshots`）。
3. 运行命令并在任意离线浏览器打开输出 HTML 文件：
   ```bash
   node packages/cli/dist/bin.js report --run <run.json> --out <evidence.html> [--meta <meta.json>] [--title "<报告标题>"] --json
   ```

## Driving it with CLI & Self-Contained HTML Probe

运行隔离验证脚本：

```bash
node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <temp-evidence>
```

脚本自动生成隔离 `eval` run JSON，执行 `node packages/cli/dist/bin.js report --run <seedRun> --out <temp>/evidence-report.html --json`，并验证：
- 命令退出码 `0`，输出 JSON 返回有效 `runId`、`cellCount` 与 `bytes > 0`。
- 输出 HTML 文件存在可读，包含 `<!doctype html>`、内嵌数据载荷 `id="ap-report-data"` 以及完整五列问题表头（`编号与问题`、`实测客观评级`、`证据形态`、`核心实测数字`、`决策建议`）。
- 零外部 CDN 校验：HTML 全文不出现 `cdn.`、`unpkg.`、`fonts.googleapis`、`cdnjs.` 等外链依赖。

## Gotchas

- **截图格式与缺失降级**：`packages/cli/src/report.ts` 仅将 `.png` / `.jpg` / `.jpeg` / `.webp` / `.gif` 或合法 `data:image/*` URI 内嵌为 Base64；不支持的扩展名或找不到的文件路径会计入 `skippedScreenshots` 而不会中止报告生成，验收时必须检查 JSON 返回的 `skippedScreenshots === 0`。
- **绝不能把原始用户路径或测试密钥漏进报告**：即使调用方误把含 `sk-*` 或宿主路径的 JSON 传给 `report`，`generateEvidenceReportHtml` 也会执行 `redactOutbound`；若需验收脱敏链路，须检查输出 HTML 中不包含原始秘密字符串且出现 `[REDACTED:*]`。
- **不经路由打开的交互表面**：报告中的单元格详情抽屉与 `id="ap-lightbox"` 截图灯箱依赖内联 `<script>` 运行，单靠静态正则无法验证浏览器运行时渲染与点击展开（需在浏览器实测或通过单测 `new Function` 语法校验补足）。

## Last verified

2026-12-25，Windows Node v24.20.0（基于 `52d11e0` + 验证体系工作区），CLI 与输出 HTML 内容实跑核验。

- 驱动入口：`verify-daemon-and-ui.mjs` 驱动 `node packages/cli/dist/bin.js report --run <seed> --out <temp-html> --json` 并读取解析产物 HTML。
- 最远到达：退出码 `0`，产出完整自包含 HTML，确认 `<!doctype html>`、`id="ap-report-data"`、五列问题表头全部存在且零外部 CDN 引用。
- 未验证：带 `--meta` 内嵌真实截图的 Base64 画廊与浏览器点击单元格抽屉/Lightbox 交互、XSS/DLP 注入探针（由 `packages/eval/tests/report-html.test.ts` 覆盖）。
