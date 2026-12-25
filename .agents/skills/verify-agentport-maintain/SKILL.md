---
name: verify-agentport-maintain
description: Maintain the project-local verify-agentport skill, feature map, and verification scripts so they stay accurate as agentport evolves: parallel read-only source audit per feature, one live verification pass across all surfaces, and at most one proven update commit. Use after changing CLI commands, DLP rules, server APIs, Web UI views/overlays, Eval runners, or HTML report output.
---

# 维护 verify-agentport 验证体系

产品代码一变，验证 skill 与 feature map 就会开始漂移。本 skill 是 [`verify-agentport`](../verify-agentport/SKILL.md) 的定期维护循环。严谨的单位是**功能模块**（`features/*.md` 的 6 份文件），不是逐字校对每一句话：每个功能都要同时完成源码核对与实时驱动，但无需重复证明同一稳定事实。

## 结果

每次维护运行结束时必须三选一，并明确给出结论：

- **clean**：全部功能均已完成源码核对与实时驱动，没有值得交付的漂移或 harness 缺口。不建提交。
- **changed**：交付一笔经重新实时驱动证明的文档、feature map 或 harness 修正。
- **blocked**：源码覆盖、实时驱动或修正交付被具体前置条件/故障阻断。准确写出阻塞点与已尝试路径。

## 修改范围

维护循环**只允许修改验证体系自身目录**：
- `.agents/skills/verify-agentport/SKILL.md`
- `.agents/skills/verify-agentport/features/**`
- `.agents/skills/verify-agentport/scripts/**`
- 必要时同步更新本文件 `.agents/skills/verify-agentport-maintain/SKILL.md`

**严禁在维护循环中修改 `packages/**` 产品代码或 `starter-packs/**` 来掩盖产品回归。** 当地图描述的预期与当前产品行为冲突时，先分清是「文档漂移」（改地图）还是「产品回归」（记录证据上报用户，绝不在地图里粉饰或削弱断言）。

## 流程

0. **定位目标。**
   确认 `.agents/skills/verify-agentport/features/README.md`、`.agents/skills/verify-agentport/SKILL.md` 以及 `scripts/` 下的 4 个可执行脚本均存在。若目标缺失，立即停止并要求先重建验证体系，不凭空编造。

1. **索引卫生。**
   先运行结构门禁：
   ```bash
   node .agents/skills/verify-agentport/scripts/check-featuremap.mjs
   ```
   核对 `features/README.md` 覆盖表与 `features/*.md` 一一对应，修复漏登、多余、重复、缺必需二级标题、缺 `Last verified` 三行或失效源码路径，保持轻量。

2. **源码波次（并行只读）。**
   按 `features/*.md` 的 6 个功能模块分别派发只读子 Agent（或按模块独立只读核查），并行阅读对应源码入口：
   - `scan-and-dlp.md` -> `packages/adapters/src/scanner.ts`, `packages/core/src/dlp.ts`, `packages/core/src/budget.ts`, `packages/cli/src/index.ts`
   - `habit-ingest.md` -> `packages/ingestor/src/**`, `packages/server/src/app.ts`
   - `cross-agent-sync.md` -> `packages/cli/src/init.ts`, `packages/cli/src/sync.ts`, `packages/core/src/manifest.ts`, `packages/adapters/src/{claude-code,codex-cli,antigravity,gemini-cli}.ts`
   - `parity-eval.md` -> `packages/eval/src/{index,runners,sandbox,graders,parsers,promptfoo,store}.ts`, `starter-packs/eval-benchmark/*/case.yaml`
   - `evidence-report.md` -> `packages/cli/src/report.ts`, `packages/eval/src/report-html.ts`
   - `web-workbench.md` -> `packages/server/src/{app,server,security,events,eval-service}.ts`, `packages/web/src/App.tsx`, `packages/web/src/components/layout/**`, `packages/web/src/views/**`

   子 Agent 永不驱动应用、永不写文件，统一返回四项：**功能摘要 / 源码入口 / 可能的漂移或无 / 一条实时验证配方**。

3. **对账与遗漏入口扫描。**
   汇总全部 6 份源码摘要，合并重叠运行状态（例如共用同一个隔离 Daemon 实例验证全部只读 API 与静态资源）。检查近期 `git log` 改动是否引入地图未登记的用户可见入口，判定缺失前必须给出具体源码路径。重点排查**不经路由打开的表面**：
   - 顶部栏 `CLI ...` Preflight 浮层（`TopBar.tsx`）
   - 全局命令面板 `Ctrl+K` / `Cmd+K`（`CommandPalette.tsx`）
   - 离线/连接失败提示横幅（`App.tsx` `daemonNotice`）
   - Promptfoo 预览弹窗/面板（`EvalView.tsx`）
   - HTML 证据报告内的单元格详情抽屉与截图 Lightbox（`report-html.ts`）

4. **实时驱动（守住三条不变式）。**
   即使源码波次未发现漂移，也必须执行真实驱动。按 `verify-agentport` 自己的启动模型执行：CLI 短生命周期隔离沙箱 + Daemon 隔离 `--port 0` 实例，并全程守住三条不变式：
   1. **失败后先自检再驱动**：首次驱动前、以及任意一次驱动失败后，必须重新运行 `node .agents/skills/verify-agentport/scripts/doctor.mjs`。若出现自检看不出的卡死状态，立即拆除并重启隔离实例，不碰运气。
   2. **清理后核验证据仍在**：每次执行 `verify-cli-and-dlp.mjs --evidence-dir <tmp-evidence>` 与 `verify-daemon-and-ui.mjs --evidence-dir <tmp-evidence>` 后，必须到 `<tmp-evidence>` 确认证据 JSON 仍存在且可解析，不靠假设。
   3. **不留任何超期存活物**：任何隔离守护进程与临时目录不得比其用途活得更久；只杀自己启动的 PID，核实端口释放；不干扰用户可能正在运行的默认 `4318` 实例。

   当外部 AI CLI 因前置条件不可达（例如 Claude OAuth 过期、未安装 `gemini`、`agy` 未登录）时，必须在对应功能文件标明具体前置条件与尝试路径（`verified-unreachable` / 写入 `Last verified` 的 `- 未验证：`）；如果地图漏写了该前置条件，即判定为文档漂移并补齐。
   若在分诊中修改了 `scripts/*.mjs`，交付前**必须重新实时驱动修改后的脚本**并再次核验证据与拆除。

5. **分诊。**
   - 用户视角路径、选项名、API 路径、UI 文案或前置条件与源码不符 -> **文档漂移**，修正 `SKILL.md` / `features/*.md`。
   - 产品行为正常但验证脚本无法驱动、误报或缺少断言 -> **harness 缺口**，修正 `scripts/*.mjs` 并同步更新 `SKILL.md` 的 `Helpers` 节。
   - 产品行为确实损坏（例如 403 守卫失效、dry-run 产生写副作用、rollback 未还原字节、HTML 报告漏外链或未脱敏） -> **产品缺陷**，完整记录复现命令与证据上报用户，**不通过改地图或弱化脚本断言来放行**。

6. **交付或停止。**
   - **changed**：重读每一份改动文件，执行：
     1. `node .agents/skills/verify-agentport/scripts/doctor.mjs`
     2. `node .agents/skills/verify-agentport/scripts/check-featuremap.mjs`
     3. `node .agents/skills/verify-agentport/scripts/verify-cli-and-dlp.mjs --evidence-dir <tmp-evidence>`
     4. `node .agents/skills/verify-agentport/scripts/verify-daemon-and-ui.mjs --evidence-dir <tmp-evidence>`
     5. `node packages/cli/dist/bin.js dlp-check .agents/skills`（确认 0 PII / 0 阻断）
     全部通过且刷新相关 `features/*.md` 的 `Last verified` 与 `features/README.md` 覆盖表后，交付一笔经证明的提交。
   - **clean / blocked**：不提交，如实汇报结论、覆盖范围、未验证边界与阻塞原因。

## 运行笔记存放规则

维护过程中的临时运行笔记、原始证据 JSON 与中间日志统一写入**仓库外临时目录**（例如 `os.tmpdir()` 下的 `agentport-maintain-<timestamp>/`），**绝不提交进 Git 仓库**，且不把未脱敏的本机路径或一次性 Token 写入任何持久文件。
