#!/usr/bin/env node
import { createProgram } from './index.js';

createProgram()
  .parseAsync(process.argv)
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`agentport error: ${message}\n`);
    process.exit(1);
  });
