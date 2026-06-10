#!/usr/bin/env node
import { buildProgram } from './cli.js';

buildProgram()
  .parseAsync()
  .catch((err) => {
    console.error(`orca: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
