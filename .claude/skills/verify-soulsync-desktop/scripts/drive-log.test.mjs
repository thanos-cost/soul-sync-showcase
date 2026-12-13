import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createDriveLog } from "./drive-log.mjs";

// Made-up value. It must never reach the log file.
const FAKE_PASSWORD = "made-up-password-4417";

// Logs one command to a fresh file and returns the raw text and the parsed line.
function logOne(cmd, outcome) {
  const dir = mkdtempSync(join(tmpdir(), "soulsync-drive-log-"));
  try {
    const file = join(dir, "drive-log.jsonl");
    createDriveLog(file).command(cmd, outcome);
    const raw = readFileSync(file, "utf8");
    return { raw, line: JSON.parse(raw) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fillPassword = { op: "fill", args: { locator: "label=Token", value: FAKE_PASSWORD } };

test("a fill the page marks redacted is logged without its value", () => {
  const result = { filled: '<input label="Token">', value: "[REDACTED]", redacted: true };
  const { raw, line } = logOne(fillPassword, { ok: true, result });
  assert.ok(!raw.includes(FAKE_PASSWORD));
  assert.deepEqual(line.args, { locator: "label=Token", value: "[REDACTED]" });
  assert.deepEqual(line.result, result);
  assert.equal(line.event, "command");
  assert.equal(line.ok, true);
});

test("a failed fill is logged without its value, also when the error repeats it", () => {
  const { raw, line } = logOne(fillPassword, {
    ok: false,
    error: `page did not answer while typing ${FAKE_PASSWORD}`,
  });
  assert.ok(!raw.includes(FAKE_PASSWORD));
  assert.equal(line.args.value, "[REDACTED]");
  assert.equal(line.error, "page did not answer while typing [REDACTED]");
});

test("a fill answer that does not say whether the field is secret is treated as secret", () => {
  const { raw } = logOne(fillPassword, { ok: true, result: { filled: '<input label="Token">' } });
  assert.ok(!raw.includes(FAKE_PASSWORD));
});

test("an ordinary fill and other commands keep their arguments", () => {
  const fill = logOne(
    { op: "fill", args: { locator: "label=Name", value: "Late Night" } },
    { ok: true, result: { value: "Late Night", redacted: false } }
  );
  assert.equal(fill.line.args.value, "Late Night");

  const select = logOne(
    { op: "select", args: { locator: "label=Filter by status", value: "new" } },
    { ok: false, error: "option not found" }
  );
  assert.equal(select.line.args.value, "new");
  assert.equal(select.line.error, "option not found");
});
