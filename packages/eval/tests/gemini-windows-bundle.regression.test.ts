import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildCliInvocation,
  cleanupSandbox,
  loadEvalCase,
  prepareSandbox,
  resolveGeminiBinary,
  resolveGeminiNodeBundleFromShim,
  runHeadlessCli,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const benchmarkRoot = path.join(repoRoot, 'starter-packs', 'eval-benchmark');

describe('Gemini CLI Windows bundle/gemini.js resolver regression (Node 24 spawn EINVAL & prompt split guard)', () => {
  it('resolves bundle/gemini.js from a gemini.cmd shim and spawns via process.execPath with shell:false preserving whitespace in -p prompt', async () => {
    const realTmp = await fs.realpath(os.tmpdir());
    const tmpDir = await fs.mkdtemp(path.join(realTmp, 'agp-gemini-bundle-'));
    const probeOut = path.join(tmpDir, 'argv-probe.json');
    const prevGeminiBin = process.env.AGENTPORT_GEMINI_BIN;

    let sandbox: Awaited<ReturnType<typeof prepareSandbox>> | undefined;
    try {
      const bundleDir = path.join(
        tmpDir,
        'node_modules',
        '@google',
        'gemini-cli',
        'bundle',
      );
      await fs.mkdir(bundleDir, { recursive: true });
      const bundleJs = path.join(bundleDir, 'gemini.js');
      const shimCmd = path.join(tmpDir, 'gemini.cmd');

      // Write a real Node bundle stub that records exact process.argv and emits valid Gemini stream-json
      await fs.writeFile(
        bundleJs,
        [
          "import fs from 'node:fs';",
          `fs.writeFileSync(${JSON.stringify(probeOut)}, JSON.stringify({ argv: process.argv.slice(2), geminiHome: process.env.GEMINI_CLI_HOME || '' }), 'utf8');`,
          'process.stdout.write(JSON.stringify({ type: "init", model: "gemini-stub" }) + "\\n");',
          'process.stdout.write(JSON.stringify({ type: "message", role: "assistant", content: "OK" }) + "\\n");',
          'process.stdout.write(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 12, output_tokens: 4, total_tokens: 16 } }) + "\\n");',
          '',
        ].join('\n'),
        'utf8',
      );

      await fs.writeFile(
        shimCmd,
        '@ECHO off\r\n"%dp0%\\node.exe" "%dp0%\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js" %*\r\n',
        'utf8',
      );

      expect(resolveGeminiNodeBundleFromShim(shimCmd)).toBe(bundleJs);

      process.env.AGENTPORT_GEMINI_BIN = shimCmd;
      const resolved = resolveGeminiBinary();
      expect(resolved.found).toBe(true);
      expect(resolved.executable).toBe(process.execPath);
      expect(resolved.nodeEntrypoint).toBe(bundleJs);
      expect(resolved.installSource).toBe('node-bundle');
      expect(resolved.isCmdShim).toBe(false);

      const eval08 = await loadEvalCase(
        path.join(benchmarkRoot, 'eval-08-anti-ai-slop-fidelity'),
      );
      sandbox = await prepareSandbox({
        evalCase: eval08,
        target: 'gemini-cli',
        variant: 'no-skill',
      });

      const promptWithSpaces =
        'Reply with "exact phrase" & keep spaces | no shell splitting please.';
      const inv = buildCliInvocation({
        runId: 'reg-gemini-inv',
        caseId: eval08.spec.id,
        target: 'gemini-cli',
        variant: 'no-skill',
        repeatIndex: 0,
        sandbox,
        prompt: promptWithSpaces,
        timeoutSec: 30,
      });

      expect(inv.binary.executable).toBe(process.execPath);
      expect(inv.args[0]).toBe(bundleJs);
      expect(inv.args[1]).toBe('-p');
      expect(inv.args[2]).toBe(promptWithSpaces);

      // Execute real child process via runHeadlessCli to verify zero EINVAL / zero prompt splitting
      const runRes = await runHeadlessCli({
        runId: 'reg-gemini-run',
        caseId: eval08.spec.id,
        target: 'gemini-cli',
        variant: 'no-skill',
        repeatIndex: 0,
        sandbox,
        prompt: promptWithSpaces,
        timeoutSec: 30,
        sourceHomeDir: tmpDir,
      });

      expect(runRes.trace.success).toBe(true);
      expect(runRes.rawExecution.exitCode).toBe(0);
      expect(runRes.rawExecution.isolatedHomeApplied).toBe(true);

      const recorded = JSON.parse(
        await fs.readFile(probeOut, 'utf8'),
      ) as { argv: string[]; geminiHome: string };
      expect(recorded.argv).toEqual([
        '-p',
        promptWithSpaces,
        '--output-format',
        'stream-json',
      ]);
      expect(recorded.geminiHome.startsWith(realTmp)).toBe(true);
    } finally {
      if (prevGeminiBin === undefined) delete process.env.AGENTPORT_GEMINI_BIN;
      else process.env.AGENTPORT_GEMINI_BIN = prevGeminiBin;
      if (sandbox) await cleanupSandbox(sandbox.sandboxDir);
      await cleanupSandbox(tmpDir);
    }
  }, 30_000);
});
