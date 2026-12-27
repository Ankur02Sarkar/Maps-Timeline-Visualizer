#!/usr/bin/env node
import { runCli } from '../src/cli.js';

runCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code ?? 0;
  })
  .catch((error) => {
    if (process.env.RECAP_DEBUG === '1') console.error(error);
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
