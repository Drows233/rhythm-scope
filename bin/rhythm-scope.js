#!/usr/bin/env node
import { main } from '../src/cli.js';

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = typeof code === 'number' ? code : 0;
    if (process.exitCode !== 0) process.exit(process.exitCode);
  })
  .catch((err) => {
    console.error(err?.stack || err);
    process.exit(1);
  });
