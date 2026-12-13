#!/usr/bin/env node
// Cancel and remove one slskd download transfer by its GUID on the active verify session's
// supervised slskd helper. Refuses any transfer not enqueued during this verification run and
// refuses any address other than 127.0.0.1 on the supervised helper's validated port.
// Usage: slskd-cancel-transfer.mjs <transfer-id>

import { cancelAndRemoveSlskdDownload, resolveSupervisedSlskdTarget } from "./slskd-client.mjs";

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0] || args[0].startsWith("-")) {
  console.error("usage: slskd-cancel-transfer.mjs <transfer-id>");
  process.exit(2);
}

try {
  const target = await resolveSupervisedSlskdTarget();
  const result = await cancelAndRemoveSlskdDownload({
    target,
    transferId: args[0],
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
} catch (err) {
  console.log(
    JSON.stringify({ error: err && err.message ? err.message : String(err) }, null, 2)
  );
  process.exit(1);
}
