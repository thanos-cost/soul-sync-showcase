import assert from "node:assert/strict";
import test from "node:test";

import { describeProcesses, mergeRecord, pidsOf } from "./webkit-procs.mjs";

const WEB = "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent";
const GPU = "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU";
const NET = "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking";

const status = (window, webkit) => ({ app: { window, webkit } });

test("pidsOf reads the pids the app's hook reports and ignores missing ones", () => {
  assert.deepEqual(pidsOf(status("open", { web_content: 74625, gpu: 74623, network: 74624 })), [
    { role: "web_content", pid: 74625 },
    { role: "gpu", pid: 74623 },
    { role: "network", pid: 74624 },
  ]);
  assert.deepEqual(pidsOf(status("closed", { web_content: null, gpu: null, network: 74624 })), [
    { role: "network", pid: 74624 },
  ]);
  for (const bad of [null, {}, { app: null }, { app: { webkit: null } }, status("open", { web_content: "1; rm" })]) {
    assert.deepEqual(pidsOf(bad), []);
  }
});

test("mergeRecord keeps every pid seen in this session, so a closed window's processes stay listed", () => {
  let record = mergeRecord(null, { appPid: 100, status: status("open", { web_content: 1, gpu: 2, network: 3 }), now: 1000 });
  assert.equal(record.appPid, 100);
  assert.equal(record.closedSince, null);
  // After the close the hook can reach only what a window gives, and the pids stay.
  record = mergeRecord(record, { appPid: 100, status: status("closed", { web_content: null, gpu: null, network: null }), now: 1010 });
  assert.deepEqual(record.seen.map((p) => p.pid).sort(), [1, 2, 3]);
  assert.equal(record.closedSince, 1010);
  // The first sighting of closed is kept, not moved by later runs.
  record = mergeRecord(record, { appPid: 100, status: status("closed", {}), now: 1100 });
  assert.equal(record.closedSince, 1010);
  // A new window clears it and adds its processes.
  record = mergeRecord(record, { appPid: 100, status: status("open", { web_content: 4, gpu: 5, network: 3 }), now: 1200 });
  assert.equal(record.closedSince, null);
  assert.deepEqual(record.seen.map((p) => p.pid).sort(), [1, 2, 3, 4, 5]);
});

test("mergeRecord starts again for another app process", () => {
  const old = mergeRecord(null, { appPid: 100, status: status("open", { web_content: 1 }), now: 1 });
  const fresh = mergeRecord(old, { appPid: 200, status: status("open", { gpu: 9 }), now: 2 });
  assert.equal(fresh.appPid, 200);
  assert.deepEqual(fresh.seen.map((p) => p.pid), [9]);
});

test("describeProcesses sums the RSS of live WebKit processes only", () => {
  const record = mergeRecord(null, { appPid: 100, status: status("open", { web_content: 1, gpu: 2, network: 3 }), now: 0 });
  const rows = {
    1: { rss: 120000, command: WEB },
    2: { rss: 30000, command: GPU },
    // Pid 3 left, and its number now belongs to an unrelated process.
    3: { rss: 999999, command: "/usr/bin/vim" },
  };
  const out = describeProcesses(record, { psRow: (pid) => rows[pid] ?? null, now: 5 });
  assert.deepEqual(
    out.rows.map((r) => [r.role, r.pid, r.state, r.rssKib]),
    [
      ["web_content", 1, "alive", 120000],
      ["gpu", 2, "alive", 30000],
      ["network", 3, "gone", 0],
    ]
  );
  assert.equal(out.totalRssKib, 150000);
  assert.deepEqual(out.lingering, []);
});

test("a WebContent or GPU process that outlives the closed window by more than 2 minutes is flagged, the network process is not", () => {
  let record = mergeRecord(null, { appPid: 100, status: status("open", { web_content: 1, gpu: 2, network: 3 }), now: 0 });
  record = mergeRecord(record, { appPid: 100, status: status("closed", {}), now: 10 });
  const alive = { 1: { rss: 1, command: WEB }, 2: { rss: 1, command: GPU }, 3: { rss: 1, command: NET } };
  const psRow = (pid) => alive[pid] ?? null;

  // 60 s after the close both are still allowed to run: the GPU process exits when idle for 60 s.
  assert.deepEqual(describeProcesses(record, { psRow, now: 70 }).lingering, []);
  assert.deepEqual(describeProcesses(record, { psRow, now: 130 }).lingering, []);
  const late = describeProcesses(record, { psRow, now: 131 });
  assert.deepEqual(late.lingering.map((p) => p.role), ["web_content", "gpu"]);

  // Once they exit, nothing is flagged.
  delete alive[1];
  delete alive[2];
  assert.deepEqual(describeProcesses(record, { psRow, now: 500 }).lingering, []);
});

test("nothing is flagged while the window is open", () => {
  const record = mergeRecord(null, { appPid: 100, status: status("open", { web_content: 1 }), now: 0 });
  const out = describeProcesses(record, { psRow: () => ({ rss: 1, command: WEB }), now: 10000 });
  assert.deepEqual(out.lingering, []);
});
