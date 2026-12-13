#!/usr/bin/env node
// The isolation check for up.sh, doctor.sh and down.sh.
// Usage:
//   process-isolation-cli.mjs record-launch <verify dir> <app pid> [env arguments of the launch]
//   process-isolation-cli.mjs check <verify dir>     prints "ok|bad<TAB>message" lines
// Exit 0 when the command ran and, for check, every check passed.

import { checkIsolation, recordLaunch } from "./process-isolation.mjs";

const [command, verifyDir, ...rest] = process.argv.slice(2);

if (command === "record-launch" && verifyDir && rest.length > 0) {
  const [pid, ...envArgs] = rest;
  recordLaunch(verifyDir, { pid, envArgs });
} else if (command === "check" && verifyDir && rest.length === 0) {
  const { passed, failed } = await checkIsolation(verifyDir);
  for (const message of passed) console.log(`ok\t${message}`);
  for (const message of failed) console.log(`bad\t${message}`);
  process.exitCode = failed.length > 0 ? 1 : 0;
} else {
  console.error("usage: process-isolation-cli.mjs record-launch <verify dir> <pid> [KEY=value...] | check <verify dir>");
  process.exitCode = 2;
}
