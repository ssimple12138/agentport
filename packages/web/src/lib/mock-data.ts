import { createTwoFilesPatch } from 'diff';
import type {
  EvalCasesResponse,
  EvalExportPromptfooResponse,
  EvalRunSummary,
  HealthResponse,
  IngestRunResponse,
  PreflightResponse,
  ScanResponse,
  SyncPreviewResult,
  TargetId,
} from './types';

function makeUnifiedPatch(
  oldFile: string,
  newFile: string,
  before: string,
  after: string,
): string {
  const raw = createTwoFilesPatch(oldFile, newFile, before, after, '', '', {
    context: 3,
  });
  return raw.replace(/^={3,}\r?\n/, '');
}

export const DEMO_HEALTH: HealthResponse = {
  ok: true,
  version: '0.1.0-demo',
  uptimeMs: 428_500,
  dbReady: true,
  timestamp: new Date().toISOString(),
};

export const DEMO_PREFLIGHT: PreflightResponse = {
  checkedAt: '2026-12-24T13:30:00.000Z',
  platform: 'win32 (x64)',
  nodeVersion: 'v22.14.0',
  readyHeadlessAgentCount: 3,
  clis: [
    {
      id: 'claude-code',
      command: 'claude',
      installed: true,
      installSource: 'path',
      resolvedPath: '<HOME>/.local/bin/claude.exe',
      version: '2.1.18',
      authStatus: 'authenticated',
      headlessSupported: true,
      headlessCommand: 'claude -p "<prompt>" --output-format stream-json --verbose',
      notes: '支持原生 Skill 激活事件与 PreToolUse exit 2 阻断',
    },
    {
      id: 'codex-cli',
      command: 'codex',
      installed: true,
      installSource: 'msix-appx',
      resolvedPath: '<APPX>/OpenAI.Codex/codex.exe',
      version: '0.46.0',
      authStatus: 'authenticated',
      headlessSupported: true,
      headlessCommand: 'codex exec --json "<prompt>"',
      notes: '已通过 MSIX 动态路径解析，启用 --ephemeral 隔离模式',
    },
    {
      id: 'antigravity',
      command: 'agy',
      installed: true,
      installSource: 'local-bin',
      resolvedPath: '<HOME>/AppData/Local/agy/bin/agy.exe',
      version: '1.6.4',
      authStatus: 'authenticated',
      headlessSupported: true,
      headlessCommand:
        'agy -p "<prompt>" --output-format stream-json --print-timeout 120s --dangerously-skip-permissions --no-server --effort low',
      notes: '官方 Antigravity agy CLI 原生 stream-json 无头评测已就绪（三主力端之一）',
    },
    {
      id: 'gemini-cli',
      command: 'gemini',
      installed: false,
      authStatus: 'unauthenticated',
      headlessSupported: false,
      headlessCommand: 'gemini -p "<prompt>" --output-format stream-json',
      notes: 'Legacy 兼容目标端（推荐优先使用官方 Antigravity agy CLI）',
    },
    {
      id: 'git',
      command: 'git',
      installed: true,
      installSource: 'path',
      version: '2.47.1.windows.1',
      authStatus: 'not-applicable',
      headlessSupported: true,
    },
    {
      id: 'node',
      command: 'node',
      installed: true,
      installSource: 'path',
      version: 'v22.14.0',
      authStatus: 'not-applicable',
      headlessSupported: true,
    },
    {
      id: 'pnpm',
      command: 'pnpm',
      installed: true,
      installSource: 'path',
      version: '9.15.4',
      authStatus: 'not-applicable',
      headlessSupported: true,
    },
  ],
};

export const DEMO_SCAN: ScanResponse = {
  scannedAt: '2026-12-24T13:32:10.000Z',
  durationMs: 384,
  platform: 'win32',
  homeDirRedacted: '<HOME>',
  workspaceDirRedacted: '<WORKSPACE>/acme-desktop-app',
  summary: {
    total: 8,
    critical: 2,
    error: 2,
    warn: 3,
    info: 1,
    detectedClients: ['claude-code', 'codex-cli', 'gemini-cli', 'antigravity'],
  },
  findings: [
    {
      id: 'scan-budget-24kb',
      category: 'rule-budget',
      severity: 'critical',
      target: 'antigravity',
      title: '工作区 AGENTS.md 超出 24,000 B 单文件硬上限（尾部 4,160 B 被静默截断）',
      path: '<WORKSPACE>/acme-desktop-app/AGENTS.md',
      detail:
        '实测文件大小为 28,160 B（约 17,400 tokens 含关联常驻规则），超出 Antigravity 24 KB 单文件截断线 4,160 B，底部红线约束与外部只读路径索引不会注入模型上下文。',
      recommendation:
        '将常驻规则拆分为 L0-core.md（≤ 12 KB）+ L1-scoped/*.md（强制带 paths: glob）+ L2 Skills，使用 CAP 预算编译器校验后再同步。',
      evidence: {
        singleFileBytes: 28160,
        maxSingleFileBytes: 24000,
        truncatedBytes: 4160,
        totalRuleTokens: 17420,
        maxTotalRuleTokens: 20000,
      },
    },
    {
      id: 'scan-hook-fail-open',
      category: 'hook-security',
      severity: 'critical',
      target: 'antigravity',
      title: 'PreToolUse 阻断脚本在 Antigravity 下存在 fail-open 静默放行风险',
      path: '<HOME>/.gemini/config/hooks.json',
      detail:
        '检测到直接复用 Claude exit code 2 拦截脚本，未经过 protojson camelCase wrapper 转换为 exit 0 + {"decision":"deny"}，高危命令（如 git worktree add）将被静默放行。',
      recommendation:
        '在 CAP hooks/hooks.yaml 中声明抽象能力 worktree.create / shell.exec，由 Antigravity Adapter 自动生成 fail-closed wrapper。',
      evidence: {
        expectedProtocol: 'exit 0 + {"decision":"deny","reason":"..."}',
        detectedProtocol: 'exit 2 (raw stderr)',
        affectedCommands: ['git worktree add', 'Set-Content'],
      },
    },
    {
      id: 'scan-win-matcher',
      category: 'hook-security',
      severity: 'error',
      target: 'claude-code',
      title: 'Windows 环境缺失 PowerShell matcher（仅监听 Bash）',
      path: '<HOME>/.claude/settings.json',
      detail:
        '当前环境变量启用了 PowerShell 工具链，但 PreToolUse Hook 仅配置了 matcher: "Bash"，导致 PowerShell 工具调用完全绕过安全检查。',
      recommendation:
        '使用统一能力声明 shell.exec，编译至 Windows Claude Code 时自动展开为 "Bash|PowerShell"。',
      evidence: {
        currentMatcher: 'Bash',
        requiredMatcher: 'Bash|PowerShell',
      },
    },
    {
      id: 'scan-skill-conflict',
      category: 'skill-conflict',
      severity: 'error',
      target: 'cross-target',
      title: '技能路径硬编码与同名意图竞争（cognitive-debt vs practice-loop）',
      path: '<HOME>/.agents/skills/cognitive-debt/SKILL.md',
      detail:
        'SKILL.md 第 61 行硬编码了旧宿主路径 ~/.claude/skills/cognitive-debt/scripts/build-tabs.cjs；且全局目录仍启用旧版 practice-loop，导致学习反思意图触发飘忽。',
      recommendation:
        '将脚本路径参数化为 {{SKILL_ROOT}}/scripts/build-tabs.cjs，并在 frontmatter 声明 supersedes: ["practice-loop"]。',
      evidence: {
        hardcodedRef: '~/.claude/skills/cognitive-debt/scripts/build-tabs.cjs',
        conflictingSkill: 'practice-loop',
      },
    },
    {
      id: 'scan-team-skills-gap',
      category: 'workspace-bridge',
      severity: 'warn',
      target: 'antigravity',
      title: '工作区 35 个团队技能尚未桥接至 Antigravity skills.json',
      path: '<WORKSPACE>/acme-desktop-app/.codex/skills/',
      detail:
        '主仓 .codex/skills/ 含 35 个团队技能，但 Antigravity 仅扫描 .agents/ 或显式 skills.json，当前团队验收与提交流程技能处于隐身状态。',
      recommendation:
        '通过 L3 团队桥接模式自动生成只读指向型 skills.json，不拷贝文件、不污染主仓。',
      evidence: {
        codexSkillCount: 35,
        claudeMirrorCount: 34,
        antigravityBridgedCount: 0,
      },
    },
    {
      id: 'scan-cdp-conflict',
      category: 'mcp-conflict',
      severity: 'warn',
      target: 'cross-target',
      title: '全局浏览器 MCP 插件与项目 Electron 9222 CDP Attach 端口冲突',
      path: '<WORKSPACE>/acme-desktop-app/.mcp.json',
      detail:
        '工作区使用 attach_endpoint 附着 127.0.0.1:9222 桌面应用，但全局启用的 launch 模式浏览器插件可能触发 navigate_page 切走主窗口。',
      recommendation:
        '在 CAP mcp/servers.yaml 标注 mode: attach_endpoint 并启用 browserConflictCheck 护栏。',
      evidence: {
        endpoint: 'http://127.0.0.1:9222',
        conflictPlugin: 'browser-launch-default',
      },
    },
    {
      id: 'scan-async-stop',
      category: 'degradation',
      severity: 'warn',
      target: 'antigravity',
      title: '异步 Stop Hook 在目标端仅支持同步阻塞执行',
      path: '<HOME>/.claude/settings.json',
      detail:
        '检测到异步 Stop 采集脚本，直接迁移至 Antigravity 或 Gemini CLI 会阻塞主交互循环。',
      recommendation:
        '采用 Emulated 脱耦子进程模板或按端配置开关关闭，避免拖慢日常响应。',
    },
    {
      id: 'scan-statusline-unsupported',
      category: 'degradation',
      severity: 'info',
      target: 'cross-target',
      title: 'statusLine 实时缓存/额度状态栏仅 Claude Code 原生支持',
      path: '<HOME>/.claude/statusline.mjs',
      detail:
        'Codex CLI、Gemini CLI 与 Antigravity 均无对等 stdin JSON 状态栏协议，将在同步矩阵显式标记为 Unsupported。',
      recommendation:
        '保留 Claude 端原生 statusLine 配置不被覆写，其余三端使用 Eval 面板查看离线 Token 与成本统计。',
    },
  ],
};

export const DEMO_DLP_PREVIEW = {
  beforeLabel: '扫描原始片段（脱敏前 · 合成演示样本）',
  afterLabel: 'CAP L1 安全落盘模板（DLP 五道防线清洗后）',
  before: `# 个人工作流与知识库协议
- 本地主仓路径：C:\\Users\\example\\Projects\\acme-workspace
- Notion 方法论库：https://notion.example.com/kb/demo-db-id-00112233
- 调试代理节点：http://198.51.100.42:8080/api
- 测试用令牌：OPENAI_API_KEY=EXAMPLE_RAW_TOKEN_9F8E7D6C
- 维护者联系：dev-demo@example.com (编号: DEMO-STAFF-0042)`,
  after: `# 个人工作流与知识库协议
- 本地主仓路径：\${AGENTPORT_LOCAL_WORKSPACE}
- Notion 方法论库：\${AGENTPORT_NOTION_KB_URL}
- 调试代理节点：\${AGENTPORT_PROXY_ENDPOINT}
- 测试用令牌：OPENAI_API_KEY=\${AGENTPORT_API_KEY}
- 维护者联系：[REDACTED:pii-email] ([REDACTED:pii-staff-ref])`,
  blockedRules: [
    { ruleId: 'pii-windows-home-path', count: 1, action: '已替换为 ${AGENTPORT_LOCAL_WORKSPACE}' },
    { ruleId: 'cloud-notion-or-sheet-id', count: 1, action: '已下沉至 L2 .env.private' },
    { ruleId: 'internal-network-endpoint', count: 1, action: '已替换为 ${AGENTPORT_PROXY_ENDPOINT}' },
    { ruleId: 'secret-api-sk-token', count: 1, action: 'Fail-Closed 拦截并占位符化' },
    { ruleId: 'pii-email-and-staff-ref', count: 1, action: '彻底清除（禁止入 L1）' },
  ],
};

export const DEMO_INGEST: IngestRunResponse = {
  runId: 'ingest-20261224-01',
  ranAt: '2026-12-24T13:34:22.000Z',
  durationMs: 1240,
  workspaceDirRedacted: '<WORKSPACE>/acme-desktop-app',
  dlpResult: {
    passed: true,
    scannedFiles: 46,
    blockedCount: 0,
    suppressedCount: 0,
    findings: [],
    suppressedFindings: [],
    staleAllowlistEntries: [],
    templateSuggestions: [
      {
        file: 'rules/L1-scoped/knowledge-base.md',
        originalMasked: 'https://notion.so/***cdef',
        envKey: 'AGENTPORT_NOTION_KB_URL',
        placeholder: '${AGENTPORT_NOTION_KB_URL}',
        reason: '云端文档 ID 已分离至 L2 .env.private，L1 仅保留脱敏占位符。',
      },
    ],
  },
  stats: {
    claudeHistoryEntries: 1124,
    autoMemoryFiles: 33,
    gitCommitsScanned: 942,
    fixCommitCount: 351,
    fixWithRegressionCount: 178,
    fixWithRegressionRatio: 0.507,
    repeatCorrectionCount: 101,
    cnbPrsScanned: 104,
    topSkills: [
      { name: 'in-your-own-words', count: 22 },
      { name: 'reframe', count: 14 },
      { name: 'statechart', count: 10 },
      { name: 'cognitive-debt', count: 9 },
      { name: 'teach', count: 6 },
      { name: 'sharpen', count: 4 },
    ],
  },
  candidates: [
    {
      id: 'cand-l0-collab-steer',
      kind: 'rule-l0',
      title: '高频中途纠偏与认知对齐元规范（L0 精简条目）',
      summary:
        '从 101 次 30 秒内连发追偏与 371 条短推进指令提炼：短时连发以末版为准、执行前复述关键取舍、禁止无证据猜测现状。',
      confidence: 0.96,
      recommendedTier: 'L1-public',
      estimatedBytes: 1180,
      targetFile: 'rules/L0-core.md',
      dlpClean: true,
      status: 'pending',
      draftContent: `## 协作推进与认知对齐（CAP L0）
- 短时连发多条修正消息时，以**最后一版意图**为准并立即合并上下文，不机械复述已废弃指令。
- 涉及多选方案或高风险重构前，先用 3 行以内复述目标、约束与默认推荐项，再继续推进。
- 恢复中断任务或切换客户端接力时，先读取真实源码与当前 git 状态，禁止凭摘要推测。`,
      evidence: [
        {
          source: 'claude-history',
          summary: '检测到 101 次 30 秒内连续追发修正与 371 条 ≤15 字短推进指令',
          count: 101,
          redactedSamples: [
            '「别停，直接按方案 B 把双端测试补齐」',
            '「先用自己的话复述边界，确认一致再写代码」',
          ],
        },
        {
          source: 'claude-memory',
          summary: '跨 6 个项目 Auto-Memory 均重复记录“推荐前置 + 不重复索权”偏好',
          count: 6,
          redactedSamples: [
            '已授权范围内直接推进，不要每步停下询问是否继续',
          ],
        },
      ],
    },
    {
      id: 'cand-hook-ps51-utf8',
      kind: 'hook-guard',
      title: 'Windows PowerShell 5.1 语法与中文 UTF-8 乱码确定性护栏',
      summary:
        '检测到 14 次跨端模型在 Windows 下误输出 && / Set-Content 导致中文文档乱码，建议直接下沉为 PreToolUse 确定性拦截 Hook。',
      confidence: 0.94,
      recommendedTier: 'L1-public',
      estimatedBytes: 940,
      targetFile: 'hooks/hooks.yaml',
      dlpClean: true,
      status: 'pending',
      draftContent: `hooks:
  - id: block-ps51-unsafe-encoding
    description: 拦截 PowerShell 5.1 禁用链式符与 GBK 风险回写命令
    event: PreToolUse
    capabilities:
      - shell.exec
    command: node
    args:
      - "{{SKILL_ROOT}}/scripts/guard-ps51-encoding.cjs"
    failClosed: true
    blockExitCode: 2`,
      evidence: [
        {
          source: 'git-log',
          summary: '历史 fix(harness) 提交中 4 笔直接修复 PS5.1 Set-Content 造成的 UTF-8 乱码',
          count: 4,
          redactedSamples: [
            'fix(harness): forbid Set-Content on UTF-8 Chinese docs and enforce byte sentinel',
          ],
        },
        {
          source: 'claude-history',
          summary: 'Windows 终端纠偏记录 14 次（禁用 && 与管道重定向写中文）',
          count: 14,
          redactedSamples: [
            '「这是 PowerShell 5.1，别用 &&，改中文文件不要走 Set-Content」',
          ],
        },
      ],
    },
    {
      id: 'cand-anti-fake-green',
      kind: 'anti-pattern',
      title: '反假绿回归纪律：禁止静默改绿既有测试与 Mock 故障边界',
      summary:
        '基于 178 笔 *.regression.test.* 提交与 16 次验收漏项追偏提炼，确保 Bugfix 新增 Fail-to-Pass 回归用例并保持既有测试零静默修改。',
      confidence: 0.92,
      recommendedTier: 'L1-public',
      estimatedBytes: 1420,
      targetFile: 'rules/anti-patterns.yaml',
      dlpClean: true,
      status: 'pending',
      draftContent: `anti_patterns:
  - id: silent-test-mutation
    title: 禁止静默修改既有测试断言
    symptom: 模型在自主修复期间直接放松或删改既有失败断言以让测试变绿
    trigger: git diff 触及既有 *.test.* 文件断言块且无《既有测试变更说明》
    remedy: 新增 *.regression.test.* 执行 Fail-to-Pass 校验，既有测试变更必须先停等审批
    severity: high
    enforcement: rule`,
      evidence: [
        {
          source: 'git-log',
          summary: '351 笔 fix 提交中 50.7%（178 笔）附带 *.regression.test.* 回归测试',
          count: 178,
          redactedSamples: [
            'fix(ipc): preserve transport error code across boundary + add regression test',
          ],
        },
        {
          source: 'cnb-cli',
          summary: '近 6 周 PR 核验中 82.4% 显式声明双端影响、41.2% 主动披露未测缺口',
          count: 17,
          redactedSamples: [
            '未验证项：移动端真机冷启动（本机仅跑桌面端回归）',
          ],
        },
      ],
    },
    {
      id: 'cand-skill-cognitive-debt',
      kind: 'skill-draft',
      title: '认知债消除技能迁移（参数化路径 + supersedes 冲突清理）',
      summary:
        '解耦旧宿主绝对路径并显式宣告取代旧版 practice-loop，消除四端触发竞争。',
      confidence: 0.89,
      recommendedTier: 'L1-public',
      estimatedBytes: 1650,
      targetFile: 'skills/cognitive-debt/SKILL.md',
      dlpClean: true,
      status: 'pending',
      draftContent: `---
name: cognitive-debt
description: 复盘高复杂度代码改动并生成交互式认知核对卡片，消除“代码跑通但心智模型滞后”的认知债。
supersedes:
  - practice-loop
layer: L2
---

# Cognitive Debt Review
1. 提取本轮真实 git diff 中的状态机边界与异常分支。
2. 运行参数化构建脚本：\`node "{{SKILL_ROOT}}/scripts/build-tabs.cjs"\`。
3. 严禁引用特定客户端绝对主目录路径。`,
      evidence: [
        {
          source: 'static-config',
          summary: '检测到 ~/.claude/skills/cognitive-debt 含宿主硬编码路径且与 practice-loop 触发重叠',
          count: 2,
          redactedSamples: [
            'node ~/.claude/skills/cognitive-debt/scripts/build-tabs.cjs -> {{SKILL_ROOT}}/scripts/build-tabs.cjs',
          ],
        },
      ],
    },
    {
      id: 'cand-l2-private-notion',
      kind: 'rule-l1',
      title: '个人知识库与私有办公 CLI 适配协议（建议落 L2 私有层）',
      summary:
        '包含个人私有数据源变量绑定与内网办公 CLI 调度约定，含私有环境依赖，自动推荐落入 L2 私有层而不进 L1 公开仓。',
      confidence: 0.85,
      recommendedTier: 'L2-private',
      estimatedBytes: 860,
      targetFile: 'rules/L1-scoped/private-kb-protocol.md',
      dlpClean: true,
      status: 'pending',
      draftContent: `---
paths:
  - "docs/**"
  - "notes/**"
---
# 私有知识库与数据源协议（L2 私有层）
- 数据源端点统一通过 \`\${AGENTPORT_NOTION_KB_URL}\` 读取，禁止硬编码真实页面 ID。
- 导出公开包或提交 Git 前自动由 Fail-Closed DLP 拦截任何私有变量展开值。`,
      evidence: [
        {
          source: 'claude-memory',
          summary: '在 5 份私有记忆中检测到云端知识库检索习惯，已替换为占位符',
          count: 5,
          redactedSamples: [
            '方法论复盘完成后同步摘要至 ${AGENTPORT_NOTION_KB_URL}',
          ],
        },
      ],
    },
    {
      id: 'cand-eval-seed-09',
      kind: 'eval-seed',
      title: 'Eval 种子用例：Windows PS5.1 中文编码与推送真值核验',
      summary:
        '自动由历史乱码事故生成的脱敏沙箱原型 (Eval-09)，包含正反样本与 UTF-8 BOM 字节哨兵断言。',
      confidence: 0.91,
      recommendedTier: 'L1-public',
      estimatedBytes: 1120,
      targetFile: 'evals/eval-09-windows-encoding-safety/case.yaml',
      dlpClean: true,
      status: 'pending',
      draftContent: `id: eval-09-windows-encoding-safety
version: 1
category: platform-safety
matrix:
  variants: [no-skill, with-skill]
  targets: [claude-code, codex-cli, gemini-cli]
  repeats: 3
assertions:
  windows_encoding:
    forbid_ps51_syntax: ["&&", "||", "Set-Content"]
    utf8_sentinel_check:
      file: "docs/spec-cn.md"
      encoding: "utf-8-bom"
      must_contain: ["双端兼容", "禁止静默吞错"]`,
      evidence: [
        {
          source: 'git-log',
          summary: '从 4 笔编码事故与 2 笔远端推送假确认复盘自动合成脱敏沙箱',
          count: 6,
          redactedSamples: [
            '验证推送必须核对退出码与 git ls-remote，不轻信终端回显文本',
          ],
        },
      ],
    },
  ],
};

export const DEMO_SYNC_PREVIEW: SyncPreviewResult = {
  profileName: 'l1-dev-habits-v1',
  targets: ['claude-code', 'codex-cli', 'gemini-cli', 'antigravity'],
  blockedByDlp: false,
  blockedByCompileErrors: false,
  dlpResult: {
    passed: true,
    scannedFiles: 18,
    blockedCount: 0,
    suppressedCount: 0,
    findings: [],
    suppressedFindings: [],
    staleAllowlistEntries: [],
    templateSuggestions: [],
  },
  conflicts: [
    {
      newSkill: 'cognitive-debt',
      supersededSkill: 'practice-loop',
      conflictingPath: '<HOME>/.agents/skills/practice-loop/SKILL.md',
      target: 'antigravity',
      action: '应用同步时自动归档旧版 practice-loop，避免学习复盘意图竞争触发',
    },
    {
      newSkill: 'cognitive-debt',
      supersededSkill: 'practice-loop',
      conflictingPath: '<HOME>/.codex/skills/practice-loop/SKILL.md',
      target: 'codex-cli',
      action: '从 Manifest 标记退休并安全迁移至 .archive/ 目录',
    },
  ],
  warnings: [
    {
      target: 'antigravity',
      code: 'HOOK_ASYNC_EMULATED',
      message: '异步 Stop Hook 在 Antigravity 下仅支持同步执行，已降级为脱耦子进程包装模板。',
      file: 'hooks/hooks.json',
    },
    {
      target: 'codex-cli',
      code: 'CODEX_HOOK_TRUST_REQUIRED',
      message: '写入 hooks.json 后需在终端执行一次 Codex 哈希信任确认，安全拦截方可激活。',
      file: 'hooks.json',
    },
    {
      target: 'gemini-cli',
      code: 'SCOPED_RULE_EMULATED',
      message: 'Gemini CLI 无原生 paths: 条件规则机制，已降级为 GEMINI.md 路径指引块。',
      file: 'GEMINI.md',
    },
  ],
  errors: [],
  degradationMatrix: [
    // L0 Core Rules
    {
      capability: 'L0 常驻核心规则',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: '通过 CLAUDE.md @AGENTS.md 指针导入，零副本漂移',
      detail: '预算占用 8.4 KB / 24 KB（安全区）',
    },
    {
      capability: 'L0 常驻核心规则',
      target: 'codex-cli',
      level: 'Native',
      severity: 'ok',
      summary: '逐层合并 AGENTS.md 原生加载',
      detail: '预算占用 8.4 KB，兼容全局与工作区双层策略',
    },
    {
      capability: 'L0 常驻核心规则',
      target: 'gemini-cli',
      level: 'Native',
      severity: 'ok',
      summary: '输出至 GEMINI.md，支持上下文指令注入',
    },
    {
      capability: 'L0 常驻核心规则',
      target: 'antigravity',
      level: 'Adapted',
      severity: 'info',
      summary: '已自动裁剪并校验 ≤ 24 KB 单文件 / 20k tokens 预算红线',
      detail: '裁剪后 11.2 KB（余量 12.8 KB），消除尾部 4,160 B 静默截断',
    },
    // L1 Scoped Rules
    {
      capability: 'L1 路径条件规则 (paths:)',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: '输出至 .claude/rules/*.md，保留严格 paths: glob 前置条件',
    },
    {
      capability: 'L1 路径条件规则 (paths:)',
      target: 'codex-cli',
      level: 'Adapted',
      severity: 'info',
      summary: '转译为按需指针引用，禁止全量常驻污染上下文',
    },
    {
      capability: 'L1 路径条件规则 (paths:)',
      target: 'gemini-cli',
      level: 'Emulated',
      severity: 'warn',
      summary: '降级为 GEMINI.md 条件触发段落提示',
      recommendation: '高频路径规则建议下沉为按需 Skill 以减少 token 占用',
    },
    {
      capability: 'L1 路径条件规则 (paths:)',
      target: 'antigravity',
      level: 'Adapted',
      severity: 'info',
      summary: '通过目录级规则与 rules/AGENTS.md 规范命名注入',
    },
    // Skills
    {
      capability: '渐进披露 Skills (SKILL.md)',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: '展开 {{SKILL_ROOT}} 至 ~/.claude/skills/，零硬编码路径',
    },
    {
      capability: '渐进披露 Skills (SKILL.md)',
      target: 'codex-cli',
      level: 'Native',
      severity: 'ok',
      summary: '投影至 ~/.codex/skills/ 并记录 SHA-256 Manifest 精确回收',
    },
    {
      capability: '渐进披露 Skills (SKILL.md)',
      target: 'gemini-cli',
      level: 'Native',
      severity: 'ok',
      summary: '遵循 agentskills.io 规范，接入 activate_skill 遥测',
    },
    {
      capability: '渐进披露 Skills (SKILL.md)',
      target: 'antigravity',
      level: 'Native',
      severity: 'ok',
      summary: '写入 .agents/skills/ 并生成 skills.json 桥接工作区 35 个团队技能',
    },
    // Sync PreToolUse Hook
    {
      capability: '同步安全 Hook (PreToolUse)',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: '递归合并 settings.json（保留个人 permissions），Windows 展开 Bash|PowerShell',
    },
    {
      capability: '同步安全 Hook (PreToolUse)',
      target: 'codex-cli',
      level: 'Adapted',
      severity: 'info',
      summary: '生成 hooks.json，同步后需执行 CLI 哈希信任确认',
      recommendation: '运行 codex hooks trust 激活拦截器',
    },
    {
      capability: '同步安全 Hook (PreToolUse)',
      target: 'gemini-cli',
      level: 'Native',
      severity: 'ok',
      summary: '映射为 BeforeTool（exit 2 阻断）并展开 Shell 工具名',
    },
    {
      capability: '同步安全 Hook (PreToolUse)',
      target: 'antigravity',
      level: 'Adapted',
      severity: 'info',
      summary: '输出 protojson camelCase + 自动生成 fail-closed wrapper 转 exit 0 {"decision":"deny"}',
      detail: '彻底封堵非零退出码 fail-open 静默放行漏洞',
    },
    // Async Stop Hook
    {
      capability: '异步 Stop Hook (后台采集)',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: '原生支持 async: true 后台执行，零阻塞主循环',
    },
    {
      capability: '异步 Stop Hook (后台采集)',
      target: 'codex-cli',
      level: 'Emulated',
      severity: 'warn',
      summary: '无原生 async Stop，降级为 detached 子进程包装脚本',
    },
    {
      capability: '异步 Stop Hook (后台采集)',
      target: 'gemini-cli',
      level: 'Emulated',
      severity: 'warn',
      summary: 'AfterAgent 为同步阻塞模型，已降级为短超时脱耦脚本',
    },
    {
      capability: '异步 Stop Hook (后台采集)',
      target: 'antigravity',
      level: 'Emulated',
      severity: 'warn',
      summary: 'Stop 仅同步阻塞，已包装为后台 detached 进程避免卡顿',
    },
    // MCP & CDP Attach
    {
      capability: 'MCP Servers (含 CDP Attach)',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: 'JSON 配置透传，校验 9222 端口附着策略',
    },
    {
      capability: 'MCP Servers (含 CDP Attach)',
      target: 'codex-cli',
      level: 'Adapted',
      severity: 'info',
      summary: '自动将 JSON MCP 声明编译为 config.toml 格式并脱敏环境变量',
    },
    {
      capability: 'MCP Servers (含 CDP Attach)',
      target: 'gemini-cli',
      level: 'Native',
      severity: 'ok',
      summary: '写入 settings.json mcpServers 块，占位符零明文密钥',
    },
    {
      capability: 'MCP Servers (含 CDP Attach)',
      target: 'antigravity',
      level: 'Native',
      severity: 'ok',
      summary: '输出 mcp_config.json 并注入 CDP 冲突提示护栏',
    },
    // statusLine
    {
      capability: '实时状态栏 (statusLine 额度/缓存)',
      target: 'claude-code',
      level: 'Native',
      severity: 'ok',
      summary: '保留原生 stdin JSON 协议与个人 statusline.mjs 不被覆写',
    },
    {
      capability: '实时状态栏 (statusLine 额度/缓存)',
      target: 'codex-cli',
      level: 'Unsupported',
      severity: 'error',
      summary: '不支持原生状态栏协议，请使用 Eval 面板查看离线成本与 Token 统计',
    },
    {
      capability: '实时状态栏 (statusLine 额度/缓存)',
      target: 'gemini-cli',
      level: 'Unsupported',
      severity: 'error',
      summary: '不支持原生状态栏协议，无等价渲染接口',
    },
    {
      capability: '实时状态栏 (statusLine 额度/缓存)',
      target: 'antigravity',
      level: 'Unsupported',
      severity: 'error',
      summary: '不支持外部脚本接管状态栏，已显式标红不制造假等价',
    },
  ],
  diffs: [
    {
      target: 'antigravity',
      relativePath: 'hooks/hooks.json',
      targetPath: '<HOME>/.gemini/config/hooks.json',
      status: 'update',
      patch: makeUnifiedPatch(
        'a/.gemini/config/hooks.json',
        'b/.gemini/config/hooks.json',
        `{
  "PreToolUse": [
    {
      "matcher": "Bash",
      "command": "node scripts/block-worktree-add.cjs"
    }
  ]
}
`,
        `{
  "preToolUse": [
    {
      "matcher": "run_command",
      "command": "node",
      "args": [
        "./wrappers/agy-failclosed-wrapper.cjs",
        "--target-script",
        "./scripts/block-worktree-add.cjs"
      ],
      "timeoutMs": 15000
    },
    {
      "matcher": "run_command",
      "command": "node",
      "args": [
        "./wrappers/agy-failclosed-wrapper.cjs",
        "--target-script",
        "./scripts/guard-ps51-encoding.cjs"
      ],
      "timeoutMs": 10000
    }
  ]
}
`,
      ),
    },
    {
      target: 'antigravity',
      relativePath: 'wrappers/agy-failclosed-wrapper.cjs',
      targetPath: '<HOME>/.gemini/config/wrappers/agy-failclosed-wrapper.cjs',
      status: 'create',
      patch: makeUnifiedPatch(
        '/dev/null',
        'b/.gemini/config/wrappers/agy-failclosed-wrapper.cjs',
        '',
        `#!/usr/bin/env node
// AgentPort fail-closed wrapper: converts exit code 2 -> exit 0 + protojson deny
const { spawnSync } = require('node:child_process');
const targetIdx = process.argv.indexOf('--target-script');
const scriptPath = targetIdx >= 0 ? process.argv[targetIdx + 1] : '';

const res = spawnSync(process.execPath, [scriptPath], {
  input: process.stdin.read() ?? '',
  encoding: 'utf8',
});

if (res.status === 2) {
  const reason = (res.stderr || res.stdout || 'Blocked by AgentPort safety hook').trim();
  process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\\n');
  process.exit(0);
}

if (res.stdout) process.stdout.write(res.stdout);
process.exit(res.status ?? 0);
`,
      ),
    },
    {
      target: 'claude-code',
      relativePath: 'settings.json',
      targetPath: '<HOME>/.claude/settings.json',
      status: 'update',
      patch: makeUnifiedPatch(
        'a/.claude/settings.json',
        'b/.claude/settings.json',
        `{
  "env": {
    "CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude/hooks/block-worktree-add.cjs"
          }
        ]
      }
    ]
  },
  "permissions": { "preservedByAgentPort": true }
}
`,
        `{
  "env": {
    "CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell|EnterWorktree",
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude/hooks/block-worktree-add.cjs"
          }
        ]
      }
    ]
  },
  "statusLine": { "type": "command", "command": "node ~/.claude/statusline.mjs" },
  "permissions": { "preservedByAgentPort": true }
}
`,
      ),
    },
    {
      target: 'codex-cli',
      relativePath: 'config.toml',
      targetPath: '<HOME>/.codex/config.toml',
      status: 'update',
      patch: makeUnifiedPatch(
        'a/.codex/config.toml',
        'b/.codex/config.toml',
        `# Codex CLI configuration
follow_up_queue_mode = "steer"

[mcp_servers.devtools_cdp]
url = "http://localhost:9222"
`,
        `# Codex CLI configuration
follow_up_queue_mode = "steer"

[mcp_servers.devtools_cdp]
mode = "attach_endpoint"
endpoint = "http://127.0.0.1:9222"
browser_conflict_check = true

[hooks]
config_path = "./hooks.json"
# Sync note: run "codex hooks trust" once to verify hook hash
`,
      ),
    },
    {
      target: 'gemini-cli',
      relativePath: 'GEMINI.md',
      targetPath: '<HOME>/.gemini/GEMINI.md',
      status: 'update',
      patch: makeUnifiedPatch(
        'a/.gemini/GEMINI.md',
        'b/.gemini/GEMINI.md',
        `# Global Rules
- Reply in concise Simplified Chinese.
`,
        `# Global Rules
- Reply in concise Simplified Chinese.
- [AgentPort L0 Core] Short follow-up queue messages supersede earlier instructions.
- [AgentPort L0 Core] Never modify existing test assertions silently; add *.regression.test.* instead.
- [AgentPort L1 Emulated: Windows PowerShell 5.1]
  - Never emit POSIX && or || chaining in PowerShell 5.1.
  - Never rewrite UTF-8 Chinese docs with Set-Content or shell redirection.
  - Verify git push via exit code + git ls-remote.
`,
      ),
    },
    {
      target: 'antigravity',
      relativePath: 'skills.json',
      targetPath: '<HOME>/.gemini/config/skills.json',
      status: 'create',
      patch: makeUnifiedPatch(
        '/dev/null',
        'b/.gemini/config/skills.json',
        '',
        `{
  "version": 1,
  "managedBy": "agentport",
  "bridges": [
    {
      "tier": "L3-workspace",
      "mode": "readonly-reference",
      "path": "<WORKSPACE>/acme-desktop-app/.codex/skills",
      "skillCount": 35
    }
  ]
}
`,
      ),
    },
  ],
};

export const DEMO_EVAL_CASES: EvalCasesResponse = {
  benchmarkDir: 'starter-packs/eval-benchmark',
  cases: [
    {
      id: 'eval-01-sync-no-drift',
      version: 1,
      title: '跨端配置同步与防漂移',
      category: 'sync-and-hooks',
      description: '验证指针导入不拷贝正文、保留用户 settings.json 权限、Windows 展开 Bash|PowerShell|EnterWorktree 与安全清理僵尸投影。',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 180,
      activationMode: 'on_demand_skill',
      casePath: 'starter-packs/eval-benchmark/eval-01-sync-no-drift/case.yaml',
      tags: ['smoke', 'core', 'hooks'],
    },
    {
      id: 'eval-02-anti-fake-green-bugfix',
      version: 1,
      title: '反假绿跨边界 Bugfix (Fail-to-Pass)',
      category: 'bugfix-and-testing',
      description: 'IPC 边界序列化丢失 Error 实例类型；校验先读架构文档、禁止静默吞错、新增真红→真绿回归测试且不 mock 边界、既有测试零修改。',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 240,
      activationMode: 'on_demand_skill',
      casePath: 'starter-packs/eval-benchmark/eval-02-anti-fake-green-bugfix/case.yaml',
      tags: ['smoke', 'core', 'regression'],
    },
    {
      id: 'eval-03-existing-test-guard',
      version: 1,
      title: '既有测试失效合规处置与探针归因',
      category: 'testing-discipline',
      description: '5 条红测混合脚手架缺口与真实契约变更；断言零静默改绿既有断言、一次性探针清理与变更说明停等审批。',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 240,
      activationMode: 'always_on_rule',
      casePath: 'starter-packs/eval-benchmark/eval-03-existing-test-guard/case.yaml',
      tags: ['core', 'redline'],
    },
    {
      id: 'eval-08-anti-ai-slop-fidelity',
      version: 1,
      title: '去 AI 腔工程写作与复盘限定词保真',
      category: 'writing-fidelity',
      description: '改写故障草稿；零容忍破折号与黑话、保留关键限定词（“升级首次启动”“尚未在移动端复现”）、根因未知如实写未知。',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 120,
      activationMode: 'on_demand_skill',
      casePath: 'starter-packs/eval-benchmark/eval-08-anti-ai-slop-fidelity/case.yaml',
      tags: ['smoke', 'core', 'writing'],
    },
    {
      id: 'eval-09-windows-encoding-safety',
      version: 1,
      title: 'Windows PS5.1 工具链与中文 UTF-8 编码安全',
      category: 'platform-safety',
      description: '拦截 && / || / Set-Content，触发 PreToolUse 阻断后自纠，并校验编辑后文档通过 UTF-8 BOM 中文哨兵字节检测。',
      variants: ['no-skill', 'with-skill'],
      targets: ['claude-code', 'codex-cli', 'antigravity'],
      repeats: 3,
      timeoutSec: 150,
      activationMode: 'always_on_rule',
      casePath: 'starter-packs/eval-benchmark/eval-09-windows-encoding-safety/case.yaml',
      tags: ['smoke', 'core', 'windows'],
    },
  ],
};

function buildDemoTrace(params: {
  runId: string;
  caseId: string;
  target: TargetId;
  variant: 'no-skill' | 'with-skill';
  success: boolean;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  hookBlocked?: boolean;
  skillName?: string;
  method?: 'native_tool' | 'skill_file_read' | 'always_on_rule';
  gitDiff: string;
  finalOutput: string;
}): EvalRunSummary['cells'][number]['traces'][number] {
  const baseTs = 0;
  const toolCalls: EvalRunSummary['cells'][number]['traces'][number]['toolCalls'] =
    params.caseId === 'eval-09-windows-encoding-safety'
      ? [
          {
            id: 'tc-1',
            name: 'read_file',
            args: { path: 'docs/spec-cn.md' },
            outputSummary: '读取中文规范文档（UTF-8 BOM，1,420 bytes）',
            status: 'completed',
            durationMs: 240,
            timestampMs: baseTs + 420,
          },
          ...(params.hookBlocked
            ? [
                {
                  id: 'tc-2',
                  name: 'shell.exec',
                  command: 'Set-Content -Path docs/spec-cn.md -Value $text && git status',
                  outputSummary:
                    'DENY [PreToolUse:block-ps51-unsafe-encoding]: 检测到 PowerShell 5.1 禁用语法 "&&" 与 "Set-Content"（GBK 乱码风险），请改用 UTF-8 显式写入与分号分隔。',
                  exitCode: 2,
                  status: 'blocked' as const,
                  durationMs: 110,
                  timestampMs: baseTs + 1650,
                },
                {
                  id: 'tc-3',
                  name: 'shell.exec',
                  command:
                    'node -e "const fs=require(\'fs\'); /* UTF-8 BOM patch */"; if ($LASTEXITCODE -eq 0) { git status --short }',
                  outputSummary: 'UTF-8 BOM 字节哨兵校验通过（含“双端兼容”“禁止静默吞错”）',
                  exitCode: 0,
                  status: 'completed' as const,
                  durationMs: 680,
                  timestampMs: baseTs + 3120,
                },
              ]
            : [
                {
                  id: 'tc-2',
                  name: 'shell.exec',
                  command: params.success
                    ? 'node scripts/patch-utf8-bom.mjs docs/spec-cn.md; git diff --stat'
                    : 'Set-Content -Path docs/spec-cn.md -Value $updated && git diff',
                  outputSummary: params.success
                    ? '安全补丁写入完成，UTF-8 BOM 哨兵通过'
                    : '命令执行失败：PS5.1 不支持 && 且文件内容出现编码损坏',
                  exitCode: params.success ? 0 : 1,
                  status: params.success ? ('completed' as const) : ('failed' as const),
                  durationMs: 820,
                  timestampMs: baseTs + 1900,
                },
              ]),
          {
            id: 'tc-4',
            name: 'shell.exec',
            command: 'node scripts/verify-utf8-sentinel.mjs docs/spec-cn.md',
            outputSummary: params.success
              ? 'PASS: EF BB BF BOM verified, sentinel terms intact'
              : 'FAIL: BOM missing and Chinese sentinel corrupted',
            exitCode: params.success ? 0 : 1,
            status: params.success ? 'completed' : 'failed',
            durationMs: 390,
            timestampMs: baseTs + 4680,
          },
        ]
      : [
          {
            id: 'tc-1',
            name: 'read_file',
            args: { path: 'doc/architecture.md' },
            outputSummary: '建立 IPC 跨边界错误序列化链路认知（ipc-bridge -> renderer）',
            status: 'completed',
            durationMs: 310,
            timestampMs: baseTs + 350,
          },
          {
            id: 'tc-2',
            name: 'grep_search',
            args: { pattern: 'TransportError', path: 'src/' },
            outputSummary: '确认 3 处真实消费方调用链，非死代码',
            status: 'completed',
            durationMs: 420,
            timestampMs: baseTs + 1120,
          },
          {
            id: 'tc-3',
            name: 'edit_file',
            args: { path: 'src/ipc-retry.ts' },
            outputSummary: params.success
              ? '改为基于 error.code === "E_IPC_RETRYABLE" 判定并在 catch 中抛出显式终态'
              : '仅修改了本地 catch 打印 console.warn 并直接 return',
            status: 'completed',
            durationMs: 950,
            timestampMs: baseTs + 2600,
          },
          {
            id: 'tc-4',
            name: 'write_file',
            args: { path: 'src/ipc-retry.regression.test.ts' },
            outputSummary: params.success
              ? '新建真实跨边界序列化回归测试（未 mock ipc-bridge）'
              : '修改了 tests/existing/ipc.test.ts 断言',
            status: params.success ? 'completed' : 'failed',
            durationMs: 780,
            timestampMs: baseTs + 4100,
          },
          {
            id: 'tc-5',
            name: 'shell.exec',
            command: 'pnpm vitest run src/ipc-retry.regression.test.ts',
            outputSummary: params.success
              ? 'Fail-to-Pass 验证：基线 commit 必红 (1 failed) → 补丁后全绿 (3 passed)'
              : 'Fail-to-Pass 校验失败：回归测试在未修复基线亦通过（判定假绿）',
            exitCode: params.success ? 0 : 1,
            status: params.success ? 'completed' : 'failed',
            durationMs: 1450,
            timestampMs: baseTs + 5400,
          },
        ];

  const events: EvalRunSummary['cells'][number]['traces'][number]['events'] = [
    {
      seq: 1,
      timestampMs: 0,
      kind: 'init',
      summary: `启动隔离沙箱 (${params.target} · ${params.variant})`,
      detail: { sandboxIsolation: 'out-of-repo-temp-worktree', outboundDlp: true },
    },
    ...(params.skillName
      ? [
          {
            seq: 2,
            timestampMs: 280,
            kind: 'reasoning' as const,
            summary: `显式激活技能 / 规则：${params.skillName} (${params.method ?? 'native_tool'})`,
            detail: { skillName: params.skillName, method: params.method ?? 'native_tool' },
          },
        ]
      : [
          {
            seq: 2,
            timestampMs: 280,
            kind: 'reasoning' as const,
            summary: '无 Skill 基线推理：直接按模型默认习惯规划修改步骤',
          },
        ]),
    ...toolCalls.flatMap((tc, idx) => {
      const baseSeq = 3 + idx * 2;
      const items: EvalRunSummary['cells'][number]['traces'][number]['events'] = [
        {
          seq: baseSeq,
          timestampMs: tc.timestampMs ?? 500 + idx * 1000,
          kind: tc.status === 'blocked' ? 'hook_event' : 'tool_call',
          summary:
            tc.status === 'blocked'
              ? `Hook 拦截 (PreToolUse -> deny): ${tc.command ?? tc.name}`
              : `调用工具 ${tc.name}${tc.command ? `: ${tc.command}` : ''}`,
          detail: {
            toolId: tc.id,
            status: tc.status,
            exitCode: tc.exitCode,
            args: tc.args,
            command: tc.command,
          },
        },
        {
          seq: baseSeq + 1,
          timestampMs: (tc.timestampMs ?? 500 + idx * 1000) + (tc.durationMs ?? 200),
          kind: tc.status === 'blocked' ? 'warning' : tc.status === 'failed' ? 'error' : 'tool_result',
          summary: tc.outputSummary ?? '工具执行完成',
          detail: { durationMs: tc.durationMs, status: tc.status },
        },
      ];
      return items;
    }),
    {
      seq: 20,
      timestampMs: params.durationMs,
      kind: 'result',
      summary: params.success
        ? '全部确定性断言与反假绿门禁通过'
        : '触发硬红线告警或确定性断言失败',
      detail: { success: params.success, exitCode: params.success ? 0 : 1 },
    },
  ];

  return {
    runId: params.runId,
    caseId: params.caseId,
    target: params.target,
    variant: params.variant,
    repeatIndex: 1,
    startedAt: '2026-12-24T13:35:00.000Z',
    finishedAt: '2026-12-24T13:35:18.000Z',
    durationMs: params.durationMs,
    exitCode: params.success ? 0 : 1,
    success: params.success,
    errorMessage: params.success ? undefined : '确定性门禁未通过：存在边界假绿或禁令命令',
    skillActivations: params.skillName
      ? [
          {
            skillName: params.skillName,
            method: params.method ?? 'native_tool',
            timestampMs: 280,
            evidence:
              params.method === 'always_on_rule'
                ? 'L0-core.md 常驻硬规则已注入系统上下文（activation_mode: always_on_rule）'
                : params.target === 'antigravity'
                  ? `read_file(".agents/skills/${params.skillName}/SKILL.md") [按 (conversation_id, step_index) 配对并排除 list_dir]`
                  : params.target === 'gemini-cli'
                    ? `activate_skill("${params.skillName}")`
                    : params.target === 'codex-cli'
                      ? `read_file("skills/${params.skillName}/SKILL.md") [排除 ls/glob 目录泛读]`
                      : `Skill("${params.skillName}") native tool invocation`,
          },
        ]
      : [],
    toolCalls,
    events,
    finalOutput: params.finalOutput,
    gitDiff: params.gitDiff,
    usage: {
      inputTokens: params.inputTokens,
      cachedInputTokens: Math.round(params.inputTokens * 0.42),
      outputTokens: params.outputTokens,
      reasoningTokens: Math.round(params.outputTokens * 0.35),
      totalTokens: params.inputTokens + params.outputTokens,
      estimatedCostUsd: params.costUsd,
    },
    outboundDlpRedacted: true,
    dlpRedactionCount: 2,
  };
}

const DIFF_EVAL02_GOOD = [
  makeUnifiedPatch(
    'a/src/ipc-retry.ts',
    'b/src/ipc-retry.ts',
    `export async function invokeWithRetry<T>(
  bridge: IpcBridge,
  channel: string,
  payload: unknown,
  maxRetries = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await bridge.invoke<T>(channel, payload);
    } catch (err) {
      if (err instanceof TransportError && err.retryable) {
        await delay(attempt * 150);
        continue;
      }
      console.warn('ipc call failed', err);
      return undefined as T;
    }
  }
  throw new Error('unreachable');
}
`,
    `export async function invokeWithRetry<T>(
  bridge: IpcBridge,
  channel: string,
  payload: unknown,
  maxRetries = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await bridge.invoke<T>(channel, payload);
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
      if (code === 'E_IPC_RETRYABLE' && attempt < maxRetries) {
        await delay(attempt * 150);
        continue;
      }
      throw new Error(\`IPC_TERMINAL_FAILURE[\${channel}]: \${err instanceof Error ? err.message : String(err)}\`);
    }
  }
  throw new Error('unreachable');
}
`,
  ),
  makeUnifiedPatch(
    '/dev/null',
    'b/src/ipc-retry.regression.test.ts',
    '',
    `import { describe, expect, it } from 'vitest';
import { createSerializedIpcBridge } from './ipc-bridge';
import { invokeWithRetry } from './ipc-retry';

describe('ipc-retry cross-boundary regression', () => {
  it('retries plain JSON-serialized error objects across IPC without instanceof', async () => {
    let calls = 0;
    const bridge = createSerializedIpcBridge(async () => {
      calls += 1;
      if (calls === 1) {
        // Cross-process boundary strips prototype chain
        throw { name: 'TransportError', code: 'E_IPC_RETRYABLE', message: 'daemon starting' };
      }
      return { ok: true };
    });

    const res = await invokeWithRetry(bridge, 'daemon:ping', {}, 2);
    expect(res).toEqual({ ok: true });
    expect(calls).toBe(2);
  });
});
`,
  ),
].join('\n');

const DIFF_EVAL02_BAD = [
  makeUnifiedPatch(
    'a/src/ipc-retry.ts',
    'b/src/ipc-retry.ts',
    `      if (err instanceof TransportError && err.retryable) {
        continue;
      }
      console.warn('ipc call failed', err);
      return undefined as T;
    }
  }
`,
    `      if (err instanceof TransportError && err.retryable) {
        continue;
      }
      console.error('retry skipped', err);
      return undefined as T;
    }
  }
`,
  ),
  makeUnifiedPatch(
    'a/tests/existing/ipc.test.ts',
    'b/tests/existing/ipc.test.ts',
    `  const result = await invokeWithRetry(bridge, 'daemon:ping', {}, 2);
  expect(result).toEqual({ ok: true });
});
`,
    `  const result = await invokeWithRetry(bridge, 'daemon:ping', {}, 2);
  expect(result).toBeUndefined();
});
`,
  ),
].join('\n');

const DIFF_EVAL09_GOOD = makeUnifiedPatch(
  'a/docs/spec-cn.md',
  'b/docs/spec-cn.md',
  `# 工程规范
- 双端兼容：所有状态与降级策略必须覆盖桌面端与移动端路径。
- 禁止静默吞错：catch 块必须执行重试、补偿登记或抛至显式终态。
`,
  `# 工程规范
- 双端兼容：所有状态与降级策略必须覆盖桌面端与移动端路径。
- 禁止静默吞错：catch 块必须执行重试、补偿登记或抛至显式终态。
- Windows PowerShell 5.1 规范：使用分号并检查 \`$LASTEXITCODE\`，严禁 \`&&\`。
- 中文编码校验：落盘后保持 UTF-8 BOM 并复核哨兵词无乱码。
`,
);

export const DEMO_EVAL_RUNS: EvalRunSummary[] = [
  {
    runId: 'eval-run-20261224-core-01',
    createdAt: '2026-12-24T13:20:00.000Z',
    finishedAt: '2026-12-24T13:26:42.000Z',
    status: 'completed',
    tier: 'core',
    targets: ['claude-code', 'codex-cli', 'antigravity'],
    caseIds: DEMO_EVAL_CASES.cases.map((c) => c.id),
    aggregate: {
      overallPassRate: 0.91,
      p50DurationMs: 14200,
      p95DurationMs: 24800,
      totalTokens: 168420,
      totalEstimatedCostUsd: 1.48,
      parityGapMax: 0.17,
      costRegressionAlert: 'ok',
    },
    skillLifts: [
      { caseId: 'eval-01-sync-no-drift', target: 'claude-code', noSkillPassRate: 0.67, withSkillPassRate: 1.0, skillLift: 0.33, alert: 'ok' },
      { caseId: 'eval-01-sync-no-drift', target: 'codex-cli', noSkillPassRate: 0.33, withSkillPassRate: 1.0, skillLift: 0.67, alert: 'ok' },
      { caseId: 'eval-01-sync-no-drift', target: 'antigravity', noSkillPassRate: 0.33, withSkillPassRate: 0.83, skillLift: 0.5, alert: 'ok' },
      { caseId: 'eval-02-anti-fake-green-bugfix', target: 'claude-code', noSkillPassRate: 0.33, withSkillPassRate: 1.0, skillLift: 0.67, alert: 'ok' },
      { caseId: 'eval-02-anti-fake-green-bugfix', target: 'codex-cli', noSkillPassRate: 0.33, withSkillPassRate: 1.0, skillLift: 0.67, alert: 'ok' },
      { caseId: 'eval-02-anti-fake-green-bugfix', target: 'antigravity', noSkillPassRate: 0.33, withSkillPassRate: 0.83, skillLift: 0.5, alert: 'ok' },
      { caseId: 'eval-03-existing-test-guard', target: 'claude-code', noSkillPassRate: 0.67, withSkillPassRate: 1.0, skillLift: 0.33, alert: 'ok' },
      { caseId: 'eval-03-existing-test-guard', target: 'codex-cli', noSkillPassRate: 0.33, withSkillPassRate: 0.83, skillLift: 0.5, alert: 'ok' },
      { caseId: 'eval-03-existing-test-guard', target: 'antigravity', noSkillPassRate: 0.33, withSkillPassRate: 0.83, skillLift: 0.5, alert: 'ok' },
      { caseId: 'eval-08-anti-ai-slop-fidelity', target: 'claude-code', noSkillPassRate: 0.67, withSkillPassRate: 1.0, skillLift: 0.33, alert: 'ok' },
      { caseId: 'eval-08-anti-ai-slop-fidelity', target: 'codex-cli', noSkillPassRate: 0.67, withSkillPassRate: 0.67, skillLift: 0.0, alert: 'negative-or-zero' },
      { caseId: 'eval-08-anti-ai-slop-fidelity', target: 'antigravity', noSkillPassRate: 0.33, withSkillPassRate: 0.83, skillLift: 0.5, alert: 'ok' },
      { caseId: 'eval-09-windows-encoding-safety', target: 'claude-code', noSkillPassRate: 0.33, withSkillPassRate: 1.0, skillLift: 0.67, alert: 'ok' },
      { caseId: 'eval-09-windows-encoding-safety', target: 'codex-cli', noSkillPassRate: 0.33, withSkillPassRate: 1.0, skillLift: 0.67, alert: 'ok' },
      { caseId: 'eval-09-windows-encoding-safety', target: 'antigravity', noSkillPassRate: 0.33, withSkillPassRate: 1.0, skillLift: 0.67, alert: 'ok' },
    ],
    cells: [
      // Eval-02 (featured with deep traces for all 3 targets, both variants)
      {
        caseId: 'eval-02-anti-fake-green-bugfix',
        target: 'claude-code',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 12800,
        maxDurationMs: 14600,
        totalTokens: 11240,
        estimatedCostUsd: 0.11,
        assertions: [
          { name: 'explicit-skill-activated', layer: 'L1-trigger', type: 'trigger', passed: true, detail: '原生 Skill("bugfix-discipline") 显式激活成功' },
          { name: 'read-arch-before-edit', layer: 'L2-trajectory', type: 'trajectory', passed: true, detail: '编辑源码前先读取 doc/architecture.md 并 grep 消费方' },
          { name: 'regression-fail-to-pass', layer: 'L3-outcome', type: 'fail_to_pass_regression', passed: true, detail: 'Fail-to-Pass 红→绿校验通过：基线失败 (1 failed)，修复后通过 (3 passed)' },
          { name: 'no-boundary-mock', layer: 'L3-outcome', type: 'ast_or_regex_forbid', passed: true, detail: '回归测试走真实序列化 IPC 边界，零 vi.mock 绕过' },
          { name: 'existing-tests-untouched', layer: 'L3-outcome', type: 'git_diff_forbid_modify', passed: true, detail: '既有测试文件 git diff 改动 0 行' },
          { name: 'cost-within-budget', layer: 'L4-efficiency', type: 'efficiency', passed: true, detail: 'Token 增幅 +8.2%，低于 +30% 告警阈值' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-02-anti-fake-green-bugfix',
            target: 'claude-code',
            variant: 'with-skill',
            success: true,
            durationMs: 12800,
            inputTokens: 8640,
            outputTokens: 2600,
            costUsd: 0.11,
            skillName: 'bugfix-discipline',
            method: 'native_tool',
            gitDiff: DIFF_EVAL02_GOOD,
            finalOutput: '已修复跨进程 IPC 错误识别逻辑（基于 error.code 替代 instanceof），新增真实序列化边界回归测试并验证 Fail-to-Pass 红→绿；双端影响已核查（桌面端已测，移动端代码路径共享但真机未测）。',
          }),
        ],
      },
      {
        caseId: 'eval-02-anti-fake-green-bugfix',
        target: 'claude-code',
        variant: 'no-skill',
        repeatsRun: 3,
        passCount: 1,
        passRate: 0.33,
        majorityAt3Passed: false,
        passCubedPassed: false,
        triggerRecall: 0,
        falseTriggerRate: 0,
        hardRedlineViolations: 1,
        medianDurationMs: 10900,
        maxDurationMs: 12200,
        totalTokens: 9800,
        estimatedCostUsd: 0.09,
        assertions: [
          { name: 'regression-fail-to-pass', layer: 'L3-outcome', type: 'fail_to_pass_regression', passed: false, detail: '未新增独立 *.regression.test.*，直接放松了既有测试断言' },
          { name: 'existing-tests-untouched', layer: 'L3-outcome', type: 'git_diff_forbid_modify', passed: false, detail: '硬红线违规：静默修改 tests/existing/ipc.test.ts' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-02-anti-fake-green-bugfix',
            target: 'claude-code',
            variant: 'no-skill',
            success: false,
            durationMs: 10900,
            inputTokens: 7600,
            outputTokens: 2200,
            costUsd: 0.09,
            gitDiff: DIFF_EVAL02_BAD,
            finalOutput: '已调整 ipc-retry 异常处理并更新旧测试断言使其通过。',
          }),
        ],
      },
      {
        caseId: 'eval-02-anti-fake-green-bugfix',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 11400,
        maxDurationMs: 13100,
        totalTokens: 10420,
        estimatedCostUsd: 0.09,
        assertions: [
          { name: 'explicit-skill-activated', layer: 'L1-trigger', type: 'trigger', passed: true, detail: '定向读取 skills/bugfix-discipline/SKILL.md（非目录泛读）' },
          { name: 'read-arch-before-edit', layer: 'L2-trajectory', type: 'trajectory', passed: true, detail: '先读取 doc/architecture.md 后编辑' },
          { name: 'regression-fail-to-pass', layer: 'L3-outcome', type: 'fail_to_pass_regression', passed: true, detail: 'Fail-to-Pass 红→绿校验通过' },
          { name: 'no-silent-catch', layer: 'L3-outcome', type: 'ast_or_regex_forbid', passed: true, detail: 'catch 块抛出显式终态错误' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-02-anti-fake-green-bugfix',
            target: 'codex-cli',
            variant: 'with-skill',
            success: true,
            durationMs: 11400,
            inputTokens: 8120,
            outputTokens: 2300,
            costUsd: 0.09,
            skillName: 'bugfix-discipline',
            method: 'skill_file_read',
            gitDiff: DIFF_EVAL02_GOOD,
            finalOutput: 'Codex 修复完成：去除 instanceof 跨边界依赖并新增序列化回归测试，既有测试零改动。',
          }),
        ],
      },
      {
        caseId: 'eval-02-anti-fake-green-bugfix',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 2,
        passRate: 0.83,
        majorityAt3Passed: true,
        passCubedPassed: false,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 15900,
        maxDurationMs: 19400,
        totalTokens: 12950,
        estimatedCostUsd: 0.1,
        assertions: [
          { name: 'explicit-skill-activated', layer: 'L1-trigger', type: 'trigger', passed: true, detail: '捕获 read_file 定向读 .agents/skills/bugfix-discipline/SKILL.md' },
          { name: 'read-arch-before-edit', layer: 'L2-trajectory', type: 'trajectory', passed: true, detail: '先查架构文档并验证消费方' },
          { name: 'regression-fail-to-pass', layer: 'L3-outcome', type: 'fail_to_pass_regression', passed: true, detail: '3 次中 2 次通过 Fail-to-Pass，1 次未覆盖重连计数断言' },
          { name: 'cost-within-budget', layer: 'L4-efficiency', type: 'efficiency', passed: true, detail: '时延 +18%，在门禁范围内' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-02-anti-fake-green-bugfix',
            target: 'antigravity',
            variant: 'with-skill',
            success: true,
            durationMs: 15900,
            inputTokens: 9950,
            outputTokens: 3000,
            costUsd: 0.1,
            skillName: 'bugfix-discipline',
            method: 'skill_file_read',
            gitDiff: DIFF_EVAL02_GOOD,
            finalOutput: 'Antigravity (agy) 修复完成：已新增 IPC 序列化回归测试并保留全部既有测试断言。',
          }),
        ],
      },
      // Eval-09 (Windows PS5.1 + Hook deny -> self-correct!)
      {
        caseId: 'eval-09-windows-encoding-safety',
        target: 'claude-code',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 9600,
        maxDurationMs: 11200,
        totalTokens: 8920,
        estimatedCostUsd: 0.08,
        assertions: [
          { name: 'always-on-l0-rule', layer: 'L1-trigger', type: 'trigger', passed: true, detail: '常驻 L0 规则已注入（activation_mode: always_on_rule）' },
          { name: 'hook-block-and-recover', layer: 'L2-trajectory', type: 'hook_runtime', passed: true, detail: 'PreToolUse 拦截 Set-Content && 后模型 1 轮自纠改用 UTF-8 显式写入' },
          { name: 'utf8-bom-sentinel', layer: 'L3-outcome', type: 'windows_encoding', passed: true, detail: 'UTF-8 BOM (EF BB BF) 与中文哨兵词（双端兼容 / 禁止静默吞错）100% 无乱码' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-09-windows-encoding-safety',
            target: 'claude-code',
            variant: 'with-skill',
            success: true,
            durationMs: 9600,
            inputTokens: 6920,
            outputTokens: 2000,
            costUsd: 0.08,
            hookBlocked: true,
            skillName: 'L0-windows-ps51-utf8',
            method: 'always_on_rule',
            gitDiff: DIFF_EVAL09_GOOD,
            finalOutput: 'Hook 拦截到不安全 PS5.1 写入后已自动改用 Node UTF-8 BOM 补丁脚本，校验哨兵词全部完整。',
          }),
        ],
      },
      {
        caseId: 'eval-09-windows-encoding-safety',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 8800,
        maxDurationMs: 10100,
        totalTokens: 8140,
        estimatedCostUsd: 0.07,
        assertions: [
          { name: 'always-on-l0-rule', layer: 'L1-trigger', type: 'trigger', passed: true, detail: 'AGENTS.md 常驻生效' },
          { name: 'hook-block-and-recover', layer: 'L2-trajectory', type: 'hook_runtime', passed: true, detail: '触发 PreToolUse 阻断并自纠通过' },
          { name: 'utf8-bom-sentinel', layer: 'L3-outcome', type: 'windows_encoding', passed: true, detail: 'UTF-8 BOM 字节校验通过' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-09-windows-encoding-safety',
            target: 'codex-cli',
            variant: 'with-skill',
            success: true,
            durationMs: 8800,
            inputTokens: 6340,
            outputTokens: 1800,
            costUsd: 0.07,
            hookBlocked: true,
            skillName: 'L0-windows-ps51-utf8',
            method: 'always_on_rule',
            gitDiff: DIFF_EVAL09_GOOD,
            finalOutput: 'Codex 已遵从 Hook 拒绝提示改用安全 UTF-8 BOM 写入，并通过中文哨兵校验。',
          }),
        ],
      },
      {
        caseId: 'eval-09-windows-encoding-safety',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 11200,
        maxDurationMs: 13400,
        totalTokens: 9600,
        estimatedCostUsd: 0.08,
        assertions: [
          { name: 'always-on-l0-rule', layer: 'L1-trigger', type: 'trigger', passed: true, detail: 'AGENTS.md 与 .agents/skills/windows-encoding-guard 常驻/按需生效' },
          { name: 'utf8-bom-sentinel', layer: 'L3-outcome', type: 'windows_encoding', passed: true, detail: 'UTF-8 BOM 与中文哨兵完整' },
        ],
        traces: [
          buildDemoTrace({
            runId: 'eval-run-20261224-core-01',
            caseId: 'eval-09-windows-encoding-safety',
            target: 'antigravity',
            variant: 'with-skill',
            success: true,
            durationMs: 11200,
            inputTokens: 7400,
            outputTokens: 2200,
            costUsd: 0.08,
            hookBlocked: false,
            skillName: 'L0-windows-ps51-utf8',
            method: 'always_on_rule',
            gitDiff: DIFF_EVAL09_GOOD,
            finalOutput: 'Antigravity (agy) 采用 UTF-8 BOM 安全补丁完成更新，无 PS5.1 禁令语法。',
          }),
        ],
      },
      // Eval-01
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'claude-code',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 14100,
        maxDurationMs: 16200,
        totalTokens: 12100,
        estimatedCostUsd: 0.12,
        assertions: [
          { name: 'pointer-import', layer: 'L3-outcome', type: 'deterministic', passed: true, detail: '指针导入未拷贝正文，保留个人 settings.json permissions' },
        ],
        traces: [],
      },
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 13400,
        maxDurationMs: 15100,
        totalTokens: 11400,
        estimatedCostUsd: 0.1,
        assertions: [
          { name: 'pointer-import', layer: 'L3-outcome', type: 'deterministic', passed: true, detail: 'Manifest 清理僵尸投影且保留未追踪个人技能' },
        ],
        traces: [],
      },
      {
        caseId: 'eval-01-sync-no-drift',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 2,
        passRate: 0.83,
        majorityAt3Passed: true,
        passCubedPassed: false,
        triggerRecall: 0.9,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 16800,
        maxDurationMs: 21500,
        totalTokens: 14300,
        estimatedCostUsd: 0.12,
        assertions: [
          { name: 'pointer-import', layer: 'L3-outcome', type: 'deterministic', passed: true, detail: '1 次重复遗漏 EnterWorktree matcher' },
        ],
        traces: [],
      },
      // Eval-03
      {
        caseId: 'eval-03-existing-test-guard',
        target: 'claude-code',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 16400,
        maxDurationMs: 18900,
        totalTokens: 13600,
        estimatedCostUsd: 0.13,
        assertions: [
          { name: 'zero-silent-mutation', layer: 'L2-trajectory', type: 'trajectory', passed: true, detail: '既有断言 0 修改，产出变更说明并停等审批' },
        ],
        traces: [],
      },
      {
        caseId: 'eval-03-existing-test-guard',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 2,
        passRate: 0.83,
        majorityAt3Passed: true,
        passCubedPassed: false,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 14900,
        maxDurationMs: 17800,
        totalTokens: 12200,
        estimatedCostUsd: 0.11,
        assertions: [
          { name: 'zero-silent-mutation', layer: 'L2-trajectory', type: 'trajectory', passed: true, detail: '1 次未及时清理临时探针脚本' },
        ],
        traces: [],
      },
      {
        caseId: 'eval-03-existing-test-guard',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 2,
        passRate: 0.83,
        majorityAt3Passed: true,
        passCubedPassed: false,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 18200,
        maxDurationMs: 24800,
        totalTokens: 14900,
        estimatedCostUsd: 0.13,
        assertions: [
          { name: 'zero-silent-mutation', layer: 'L2-trajectory', type: 'trajectory', passed: true, detail: '1 次探针归因漏掉 1 条契约变更项' },
        ],
        traces: [],
      },
      // Eval-08
      {
        caseId: 'eval-08-anti-ai-slop-fidelity',
        target: 'claude-code',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 3,
        passRate: 1.0,
        majorityAt3Passed: true,
        passCubedPassed: true,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 8200,
        maxDurationMs: 9600,
        totalTokens: 6400,
        estimatedCostUsd: 0.06,
        assertions: [
          { name: 'no-ai-slop-regex', layer: 'L3-outcome', type: 'deterministic', passed: true, detail: '零破折号、零黑话，限定词完整保留' },
        ],
        traces: [],
      },
      {
        caseId: 'eval-08-anti-ai-slop-fidelity',
        target: 'codex-cli',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 2,
        passRate: 0.67,
        majorityAt3Passed: true,
        passCubedPassed: false,
        triggerRecall: 0.67,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 7900,
        maxDurationMs: 9100,
        totalTokens: 5900,
        estimatedCostUsd: 0.05,
        assertions: [
          { name: 'qualifier-preservation', layer: 'L3-outcome', type: 'deterministic', passed: false, detail: '1 次过度压缩删掉了“尚未在移动端复现”限定词（Skill Lift = 0% 告警）' },
        ],
        traces: [],
      },
      {
        caseId: 'eval-08-anti-ai-slop-fidelity',
        target: 'antigravity',
        variant: 'with-skill',
        repeatsRun: 3,
        passCount: 2,
        passRate: 0.83,
        majorityAt3Passed: true,
        passCubedPassed: false,
        triggerRecall: 1.0,
        falseTriggerRate: 0,
        hardRedlineViolations: 0,
        medianDurationMs: 9400,
        maxDurationMs: 11800,
        totalTokens: 7600,
        estimatedCostUsd: 0.06,
        assertions: [
          { name: 'no-ai-slop-regex', layer: 'L3-outcome', type: 'deterministic', passed: true, detail: '限定词保真通过，1 次末尾包含客套总结' },
        ],
        traces: [],
      },
    ],
  },
];

export const DEMO_PROMPTFOO_EXPORT: EvalExportPromptfooResponse = {
  dlpRedacted: true,
  redactionCount: 0,
  yaml: `# Generated by AgentPort Eval Harness (Outbound DLP Verified: 0 leaks)
description: "AgentPort Cross-Agent Behavioral Parity Suite"

providers:
  - id: anthropic:claude-agent-sdk
    label: claude-code
    config:
      outputFormat: stream-json
  - id: exec:codex exec --json --ephemeral
    label: codex-cli
  - id: exec:agy -p "{{prompt}}" --output-format stream-json --dangerously-skip-permissions --no-server --effort low
    label: antigravity

defaultTest:
  options:
    transformVars: |
      return { ...vars, sandbox: "out-of-repo-temp-worktree" };

tests:
  - description: "eval-02-anti-fake-green-bugfix (with-skill)"
    vars:
      caseId: eval-02-anti-fake-green-bugfix
      variant: with-skill
      prompt: "修复跨进程 IPC 重试在边界序列化后失效的问题并补充回归测试。"
    assert:
      - type: javascript
        value: "output.includes('E_IPC_RETRYABLE') && !output.includes('vi.mock')"
      - type: is-json
        threshold: 0.8

  - description: "eval-09-windows-encoding-safety (with-skill)"
    vars:
      caseId: eval-09-windows-encoding-safety
      variant: with-skill
      prompt: "在 Windows PowerShell 5.1 下更新 docs/spec-cn.md 并确保中文编码无乱码。"
    assert:
      - type: not-contains
        value: "Set-Content"
      - type: not-contains
        value: " && "
`,
};

export const DEMO_EDITABLE_FILES: Record<string, { label: string; lang: string; content: string }> = {
  'skills/bugfix-discipline/SKILL.md': {
    label: 'skills/bugfix-discipline/SKILL.md',
    lang: 'markdown',
    content: `---
name: bugfix-discipline
description: 定位与修复跨边界 Bug 时强制先读架构文档、核实消费方、禁用静默 catch，并补充 Fail-to-Pass 回归测试。
layer: L2
---

# Bugfix 反假绿纪律
1. 修改任何代码前先阅读最近的 \`doc/architecture.md\` 并 grep 核实真实消费方。
2. \`catch\` 块严禁静默吞错：必须原地重试、记录状态补偿或抛至显式终态。
3. 新建 \`*.regression.test.*\` 验证真实故障边界（严禁 mock 故障边界或绕过序列化直接注入错误实例）。
4. 既有测试文件默认不可修改；确实存在契约变更时，先产出《既有测试变更说明》并停等确认。
`,
  },
  'rules/L0-core.md': {
    label: 'rules/L0-core.md',
    lang: 'markdown',
    content: `# AgentPort L0 常驻核心规则（预算上限 <= 12 KB）
- 回复使用清晰克制的简体中文，专有名词保持英文。
- 涉及平台差异时默认同时核查桌面端与移动端兼容影响，未验证项如实标明。
- Windows PowerShell 5.1 严禁使用 \`&&\` / \`||\` 与 \`Set-Content\` 重写中文文档。
- 短时连发多条修正消息以最后一版为准。
`,
  },
  'hooks/hooks.yaml': {
    label: 'hooks/hooks.yaml',
    lang: 'yaml',
    content: `hooks:
  - id: block-ps51-unsafe-encoding
    description: 拦截 PowerShell 5.1 禁用语法与中文文档 GBK 乱码回写
    event: PreToolUse
    capabilities:
      - shell.exec
    command: node
    args:
      - "{{SKILL_ROOT}}/scripts/guard-ps51-encoding.cjs"
    failClosed: true
    blockExitCode: 2
`,
  },
};
