// Writes <evidence>/drive-log.jsonl for server.mjs. A fill value is written only when the page
// answered that the target field is not secret. A password field, a failed fill, and an answer
// without that flag all log "[REDACTED]".

import { appendFileSync } from "node:fs";

import { REDACTED } from "./page-ops.mjs";

export function createDriveLog(file) {
  const record = (entry) => {
    appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  };

  const command = ({ op, args }, { ok, result, error }) => {
    if (op === "fill" && !(ok && result?.redacted === false)) {
      const value = args?.value;
      if (value) error = error?.replaceAll(value, REDACTED);
      args = { ...args, value: REDACTED };
    }
    record({ event: "command", op, args, ok, result, error });
  };

  return { record, command };
}
