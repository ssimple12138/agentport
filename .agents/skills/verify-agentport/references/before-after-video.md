# 演示与修改前后对比录像指南（`agentport ui`）

用于向审阅者直观呈现 `agentport ui`（5 视图工作台与非路由浮层）的实际操作流程，或审阅「只改了样式/布局、行为与逻辑未变」一类 UI 改动：把同一份固定步长的演示计划分别跑在**基线版本**与**当前版本**上，录两段视频，按字幕锚点对齐，再用 `ffmpeg` 合成左右对比视频、逐步对照图与局部放大图。

> **核心原则**：录像**只是审阅材料，不是通过证据**。旧代码跑在新依赖或不同窗口尺寸下可能渲染失真，演示步骤也可能依赖离线/脱敏夹具，只能展示外观与可见交互。`agentport` 的核心逻辑正确性、四层本地安全防线、五道防线 Fail-Closed DLP、Manifest/回滚字节等价与跨端行为等价，**必须由可重跑的验证脚本与真实轨迹评测证明**（`verify-cli-and-dlp.mjs`、`verify-daemon-and-ui.mjs`、`pnpm test`、`agentport eval` + `agentport report`）；录像只帮审阅者看见视觉差异。

---

## 前置条件与隔离要求

1. **必需工具**：
   - `ffmpeg`（在 `PATH` 可用，用于录屏编码、时间戳对齐、`hstack` 左右拼接、按秒抽帧与局部裁剪）。若本机未安装 `ffmpeg`，录像步骤标为 `verified-unreachable`（写明缺少 `ffmpeg`），不影响脚本与 Eval 验证结论。
   - 浏览器自动化录屏驱动二选一：
     - **Playwright / Puppeteer 浏览器脚本**（推荐，跨 Windows/macOS/Linux）：启动固定视口（如 `1440×900`，`deviceScaleFactor: 1` 或 `2`）的 Chromium 并启用 `recordVideo`，由脚本直接驱动页面 DOM。
     - **本地桌面录屏 + CDP**：启动带 `--remote-debugging-port=9222` 的 Chromium/Edge，配合 `ffmpeg` 窗口捕获（Windows `gdigrab`，务必加 `-use_wallclock_as_timestamps 1` 防止重编译或高 CPU 掉帧导致时间轴缩短）。
2. **禁止污染用户实例与泄露隐私**：
   - 始终使用隔离端口与隔离数据目录启动 `agentport ui`：
     ```bash
     node packages/cli/dist/bin.js ui --port 0 --no-open --runs-dir <temp-runs> --home <temp-home> --workspace <temp-workspace>
     ```
   - 严禁录制真实 `~/.claude` / `~/.codex` / `~/.gemini` 中的个人历史或未脱敏路径；必须使用脱敏夹具（或 `--runs-dir` 中经 `redactOutbound` 脱敏的 JSON 报告）。
   - **严禁把一次性 Token 录进画面**：脚本必须先访问 `http://127.0.0.1:<port>/auth/exchange?token=...` 完成 `302` 跳转到 `/`（确认地址栏已不含 `?token=`），并核对 `#root` 已挂载且顶部栏状态为 `SSE 实时`（切勿把 Daemon 离线回退的 `离线预览` demo 数据误录为真机数据）之后，再开始录制。

---

## 先定审阅内容，再录

1. **从源码列触发表，不凭印象点界面**：先从 `packages/web/src/` 列出本轮要审阅的视图、状态与非路由表面（文件、触发条件、稳定句柄、真实文案、`[真实]` 或 `[模拟/脱敏夹具]`）。常见触发面包括：
   - 5 个主视图（`nav[aria-label="工作台视图"]` 下按钮：`资产扫描`、`习惯萃取`、`跨端同步`、`效果评测`、`轨迹诊断`）
   - 顶部栏 `CLI ...` Preflight 浮层与 `重新探测`（`packages/web/src/components/layout/TopBar.tsx`）
   - `Ctrl+K` / `Cmd+K` 全局命令面板（`packages/web/src/components/layout/CommandPalette.tsx`，`label="AgentPort 全局命令面板"`）
   - 明暗主题切换（`button[aria-label="切换主题"]`）与 `本机` / `演示` 数据源切换
   - 离线/异常提示横幅（`packages/web/src/App.tsx` `daemonNotice`）
2. **确认每个触发点在用户界面真实可达**：只有从导航、按钮或快捷键走得到的表面才纳入录像；走不到的代码分支记为孤立/死代码候选报给用户。
3. **按视觉形态分组**：异常态（预算超限、DLP 阻断、ReactFlow 拓扑降级节点、Eval 失败单元格、Waterfall Hook 自纠块）优先审；重复常规列表仅取代表样本。
4. **演示字幕只用真实文案**：每步在画面左下角固定区域叠加一条高对比度深色字幕框，写清：`步骤序号 + 触发动作 + 源码文件 + [真实/夹具]`。基线已有的旧缺陷标明「旧行为」，避免审阅人把旧 bug 误当新设计。

---

## 标准录制与前后对比流程

1. **确保双版本隔离（优先使用独立 git worktree）**：
   - 优先把基线提交检出到仓库外临时 worktree（完成 `pnpm install` 与 `pnpm build`），与当前工作区各自用 `--port 0 --no-open` 启动隔离 `agentport ui`。
   - 这样既不会污染当前工作区，也不会在切换分支或替换文件时触发 Vite 读到半写文件导致 `#root` 白屏，也避免多人/多任务并行冲突。
2. **编写固定步长的浏览器演示计划脚本**：
   - 将所有操作步骤（例如切换 5 个视图、打开 Preflight 浮层、打开 `Ctrl+K`、切换明暗主题）封装在浏览器端顺序执行的异步计划数组中，每步采用**统一驻留时长**（例如 `holdMs = 2600`），且首步开始前等待固定缓冲并绘制左下角字幕框。
   - 全部步骤必须在单个浏览器脚本内连续执行完毕，**不要**每执行一步就回传给 Agent 模型思考再发下一步（模型往返延迟会破坏固定步长并截断后半程录制）。
3. **录制基线视频（`before.mp4`）与当前视频（`after.mp4`）**：
   - 相同视口尺寸（如 `1440×900`）、相同主题初态、相同脱敏 `--runs-dir` 与 `--home` 夹具、相同演示计划，分别输出到仓库外 `<evidence-dir>/video/before.mp4` 与 `<evidence-dir>/video/after.mp4`。
   - 若使用 `ffmpeg` 桌面捕获，总录制时长 = `启动缓冲 + Σ步骤时长 + 尾部冗余 3s`；若录制先于演示计划完成，该素材立即作废。
4. **合成前先按秒抽帧核对**：
   ```bash
   ffmpeg -i before.mp4 -vf fps=1 before-check-%03d.png
   ffmpeg -i after.mp4  -vf fps=1 after-check-%03d.png
   ```
   亲眼核对两段均完整录到最后一步、无白屏、无未认证停在 `离线预览`、无敏感路径入镜。
5. **按字幕锚点对齐并合成左右对比视频与逐步对照图**：
   - 两段录像的启动延迟通常存在 `0.3s–0.8s` 差异。以左下角固定深色字幕框**首次出现**的时刻（`t_before`、`t_after`）作为对齐锚点，而不是用半透明 UI 元素做亮度检测。
   - 左右并排对比视频合成示例（以对齐偏移裁齐后 `hstack`）：
     ```bash
     ffmpeg -ss <t_before> -i before.mp4 -ss <t_after> -i after.mp4 \
       -filter_complex "[0:v]drawtext=text='BEFORE':x=16:y=16:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.7[l];[1:v]drawtext=text='AFTER':x=16:y=16:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.7[r];[l][r]hstack=inputs=2" \
       -c:v libx264 -pix_fmt yuv420p -shortest side-by-side.mp4
     ```
   - 逐步对照图按 `锚点 + 1.2s + k * stepSec` 抽帧；关键改动区域（如 TopBar、SyncView 拓扑图、EvalView 矩阵）再叠加 `crop=w:h:x:y` 输出局部放大对比图。
6. **拆除与证据保留**：
   - 精准终止本轮启动的 `agentport ui` 子进程 PID（核实端口已释放）与浏览器进程，清理临时 `--runs-dir` / `--home` / 临时 worktree。
   - **永不删除 `<evidence-dir>`**，且绝不把 `.mp4` / 大尺寸 PNG 提交进 Git 仓库。

---

## 交付给审阅者的内容

每次提交一组录像审阅材料时，同时附上：
1. 产物路径（均位于仓库外 `<evidence-dir>`）：左右对比视频、逐步对照图、局部放大图。
2. 源码触发表：每步的触发条件、稳定句柄、真实文案、源码位置与 `[真实]`/`[夹具]` 标记。
3. 不可替代的硬证明摘要：`verify-cli-and-dlp.mjs`、`verify-daemon-and-ui.mjs`、`pnpm test` 及（如涉及行为改动）`agentport eval` + `agentport report` 的实跑结果。
4. 局限与未验证边界：明确标注哪些步骤使用了脱敏夹具、哪些动态数据未连真机外部 CLI。
