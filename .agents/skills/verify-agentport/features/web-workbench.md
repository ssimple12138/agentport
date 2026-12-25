# 加固本地 Daemon 与 5 视图工作台

## Sub-features

- 四层加固本地 Hono Daemon（`agentport ui` / `@agentport/server`）：
  1. 严格仅绑定回环地址（`127.0.0.1` / `::1`，拒绝 `0.0.0.0`），支持 `--port 0` 随机隔离端口。
  2. 32 字节一次性启动令牌在 `GET /auth/exchange?token=<hex>` 以常量时间校验并立即失效（防重放），下发 `agentport_session=...; HttpOnly; SameSite=Strict; Path=/` Cookie 并 `302 Location: /` 剥离 URL 令牌。
  3. 全局注入安全响应头：`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、严格 `Content-Security-Policy`（含 `frame-ancestors 'none'`）。
  4. 精确校验 `Host`（防 DNS Rebinding）、`Origin`、`Sec-Fetch-Site`（阻断 `cross-site`），且所有 `/api/*` 强制校验会话 Cookie（未通过一律返回 HTTP `403`）。
- 5 视图本地 React 工作台（`@agentport/web`）与实时 SSE 总线（`GET /api/events`）：
  - 5 个主视图：`ScanView`（资产扫描）、`IngestView`（习惯萃取）、`SyncView`（跨端同步）、`EvalView`（效果评测）、`TraceView`（轨迹诊断），默认自动加载 `<home>/.agentport/eval-runs/`（或 `--runs-dir`）中的本地评测记录。
  - 非路由浮层与控件：`TopBar` 内的 `CLI ...` Preflight 弹出层、数据源切换（`本机` / `演示`）、明暗主题切换（`button[aria-label="切换主题"]`）、`Ctrl+K` / `Cmd+K` 全局命令面板（`CommandPalette`），以及 Daemon 离线时的 `daemonNotice` 提示横幅。

源码入口：`packages/cli/src/ui.ts`、`packages/server/src/server.ts`、`packages/server/src/app.ts`、`packages/server/src/security.ts`、`packages/server/src/events.ts`、`packages/server/src/eval-service.ts`、`packages/web/src/App.tsx`、`packages/web/src/components/layout/Sidebar.tsx`、`packages/web/src/components/layout/TopBar.tsx`、`packages/web/src/components/layout/CommandPalette.tsx`。

## How to get to it (user POV)

1. 构建全部 7 个包（含 `packages/web/dist`）后启动隔离守护进程：
   ```bash
   node packages/cli/dist/bin.js ui --port 0 --no-open --runs-dir <temp-runs> --home <temp-home>
   ```
2. 在浏览器打开 stdout 仅打印一次的 `http://127.0.0.1:<port>/auth/exchange?token=...`，浏览器自动携带 `HttpOnly` Cookie 跳转至 `http://127.0.0.1:<port>/`。
3. 通过左侧栏 `nav[aria-label="工作台视图"]` 的 5 个按钮（`资产扫描`、`习惯萃取`、`跨端同步`、`效果评测`、`轨迹诊断`）或 `Ctrl+K` 命令面板在 5 视图间切换；点击顶部栏 `CLI ...` 按钮查看本机 CLI 探测明细，或切换 `本机` / `演示` 模式与浅色/深色主题。

## Driving it with Isolated Daemon HTTP API & Browser

1. **自动化端到端 Daemon 安全、API 与静态资源驱动**：
   ```bash
   node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <temp-evidence>
   ```
   该脚本按真实链路依次验证：
   - 隔离拉起 `agentport ui --port 0 --no-open --runs-dir <tmp> --home <tmp> --workspace <tmp>`，从 stdout 捕获一次性认证链接。
   - 4 个 403 安全负探针（无 Cookie、伪造 `Host: evil.example:<port>`、跨站 `Origin: https://evil.example`、`Sec-Fetch-Site: cross-site`）全部返回 `403` 且携带四项安全响应头。
   - `/auth/exchange?token=...` 返回 `302 Location: /` + `HttpOnly; SameSite=Strict` Cookie，立刻重放同一 Token 返回 `403`。
   - 携带有效 Cookie 实测 `GET /api/health`、`GET /api/preflight`、`POST /api/scan`、`GET /api/eval/cases`、`GET /api/eval/runs` 全部 HTTP `200`。
   - 请求 `GET /` 确认返回已构建 SPA HTML（含 `<div id="root">`、不含未构建回退提示），并遍历加载 HTML 引用的全部 `/assets/*.js` 与 `/assets/*.css` 静态资源（全部 HTTP `200` 且非空）。
   - 仅精准关闭脚本自己启动的 PID，并主动探测确认绑定端口已释放。
2. **浏览器交互驱动补充**（需要视觉/布局验收时）：打开一次性 `/auth/exchange` URL 后，核对顶部栏状态为 `SSE 实时`（而非 `离线预览`），依次点击 `nav[aria-label="工作台视图"]` 下的 5 个视图按钮、展开 `CLI ...` 浮层、按 `Ctrl+K` 呼出命令面板并点击 `button[aria-label="切换主题"]`。若需录制实际操作或修改前后对比视频供人工审阅，按 [before-after-video.md](../references/before-after-video.md) 执行（录像仅作审阅材料，逻辑与跨端等价仍由脚本与 Eval 证明）。

## Gotchas

- **Daemon 离线时前端会自动回退演示数据（`mode === 'demo'`）**：`packages/web/src/App.tsx` 挂载时先探 `GET /api/health`，若失败或未换取 Cookie（403）会静默停留在 `demo` 模式并展示 `DEMO_*` 脱敏样例数据。浏览器验收时**必须确认顶部栏显示 `SSE 实时` 且选中 `本机`**，绝不能把离线演示预览误判为真机数据已接通。
- **一次性 Token 只能换取一次**：浏览器刷新 `/auth/exchange?token=...` 会触发 `403 INVALID_OR_USED_TOKEN`；若要重开新会话需直接访问 `/`（已有 Cookie 时）或重启隔离 Daemon 拿新 Token。
- **未构建 `packages/web/dist` 时的回退页**：如果忘记运行 `pnpm build`（特别是 `@agentport/web`），`GET /` 仍返回 HTTP `200` 但正文是 `Web UI dist not built yet`，因此就绪校验必须检查 `<div id="root">` 与 `/assets/*` 而不是只看状态码 `200`。
- **禁止批杀进程**：默认端口 `4318` 可能有用户正在浏览的实例；验证脚本必须使用 `--port 0` 并仅关闭自己 `spawn` 出来的 PID。

## Last verified

2026-12-25，Windows Node v24.20.0（基于 `52d11e0` + 验证体系工作区），隔离 `agentport ui --port 0` 实例实跑。

- 驱动入口：`verify-daemon-and-ui.mjs` 驱动隔离 Daemon 启动、4 项 403 安全探针、`/auth/exchange` + 重放、5 个只读 API、`/` 与全部 `/assets/*` 静态资源、PID 精准关闭与端口释放探测。
- 最远到达：全部安全探针返回 `403` 与完整安全头；Cookie 换取 `302` 且重放 `403`；5 个只读 API 全部 `200`；已构建 Web UI HTML 与 JS/CSS 静态产物全部 `200`；拆除后端口确认释放且证据保留。
- 未验证：`GET /api/events` SSE 长连接流式事件推送、真实浏览器/CDP 下的 5 视图交互渲染、`TopBar` Preflight 浮层、`CommandPalette` 快捷键与明暗主题切换视觉检视。
