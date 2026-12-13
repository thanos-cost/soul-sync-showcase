#!/usr/bin/env node
// List download transfers and states from the active verify session's supervised slskd helper.
// Reads the API key from the session data folder's secrets.json in-process and never prints or
// logs it. Refuses any address other than 127.0.0.1 on the supervised helper's validated port.
// Usage: slskd-transfers.mjs [--include-removed]

import { listSlskdDownloads, resolveSupervisedSlskdTarget } from "./slskd-client.mjs";

const args = process.argv.slice(2);
let includeRemoved = false;
for (const arg of args) {
  if (arg === "--include-removed") {
    includeRemoved = true;
  } else {
    console.error("usage: slskd-transfers.mjs [--include-removed]");
    process.exit(2);
  }
}

try {
  const target = await resolveSupervisedSlskdTarget();
  const result = await listSlskdDownloads({ target, includeRemoved });
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
} catch (err) {
  console.log(
    JSON.stringify({ error: err && err.message ? err.message : String(err) }, null, 2)
  );
  process.exit(1);
}
