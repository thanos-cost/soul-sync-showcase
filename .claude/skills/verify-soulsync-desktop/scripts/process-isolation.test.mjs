import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { boundLine, logLine, makeSession, overrideLine, socketFor } from "./process-isolation.fixture.mjs";
import { checkIsolation, protectedPaths, recordLaunch, socketPathFor } from "./process-isolation.mjs";

// What up.sh does around a launch: start the app, note its pid, record what it was started with.
async function launch(s, { log = s.healthyLog(), ...spawnOptions } = {}) {
  const app = await s.spawnApp(spawnOptions);
  s.writeState({ APP_PID: String(app.pid) });
  recordLaunch(s.verifyDir, { pid: app.pid, envArgs: s.envArgs() });
  s.writeLog(log);
  return app;
}

const check = (s) => checkIsolation(s.verifyDir, s.options);
const failures = async (s) => (await check(s)).failed.join("\n");

async function withSession(run, options) {
  const s = makeSession(options);
  try {
    await run(s);
  } finally {
    s.cleanup();
  }
}

test("an app that holds only files in the skill's own folders passes, with and without the override", async () => {
  for (const testData of [true, false]) {
    await withSession(
      async (s) => {
        const mine = [s.file(s.dataDir, "library.db"), s.file(s.verifyDir, "library", "Tone.wav")];
        await launch(s, { open: mine });
        const result = await check(s);
        assert.deepEqual(result.failed, []);
        assert.ok(result.passed.length > 0);
      },
      { testData }
    );
  }
});

test("an open file under each protected path fails", async () => {
  const cases = [
    (s) => s.file(s.owner.appFolder, "library.db"),
    (s) => s.file(s.owner.caches, "library_cache.db"),
    (s) => s.file(s.owner.music, "SoulseekSync", "Float", "a.mp3"),
    (s) => s.file(s.owner.checkout, "data", "songs.db"),
    (s) => s.file(s.owner.checkout, "data", "songs.db-journal"),
  ];
  for (const makeProtected of cases) {
    await withSession(async (s) => {
      const target = makeProtected(s);
      await launch(s, { open: [target] });
      const failed = await failures(s);
      assert.ok(failed.includes(target), `${target} not reported in: ${failed}`);
    });
  }
});

test("the rest of the owner's checkout is not protected", async () => {
  await withSession(async (s) => {
    await launch(s, { open: [s.file(s.owner.checkout, "data", "other.txt")] });
    assert.deepEqual((await check(s)).failed, []);
  });
});

test("a path that reaches a protected path through a symlink fails", async () => {
  await withSession(async (s) => {
    const target = s.file(s.owner.music, "a.mp3");
    const link = path.join(s.verifyDir, "library-link");
    fs.symlinkSync(s.owner.music, link);
    await launch(s, { open: [path.join(link, "a.mp3")] });
    assert.ok((await failures(s)).includes(target));
  });
});

test("a protected file held by a child of the app fails", async () => {
  await withSession(async (s) => {
    const target = s.file(s.owner.appFolder, "secrets.json");
    await launch(s, { childOpen: [target] });
    assert.ok((await failures(s)).includes(target));
  });
});

test("a child that outlives a killed app is still checked", async () => {
  await withSession(async (s) => {
    const target = s.file(s.owner.caches, "yt-dlp.part");
    const app = await launch(s, { childOpen: [target] });
    app.kill("SIGKILL");
    await new Promise((resolve) => app.once("exit", resolve));
    assert.ok((await failures(s)).includes(target));
  });
});

test("another app writing to the owner's folders does not fail the test session", async () => {
  await withSession(async (s) => {
    await launch(s, { open: [s.file(s.dataDir, "library.db")] });
    // The owner's installed app: not started by this session, busy in its own folders.
    const owners = await s.spawnApp({ open: [s.file(s.owner.appFolder, "library.db")] });
    fs.appendFileSync(path.join(s.owner.appFolder, "library.db"), "more\n");
    assert.deepEqual((await check(s)).failed, []);
    assert.equal(owners.exitCode, null);
  });
});

test("a failure seen once stays a failure after the file is closed and the app is gone", async () => {
  await withSession(async (s) => {
    const target = s.file(s.owner.appFolder, "library.db");
    const app = await launch(s, { open: [target] });
    assert.ok((await failures(s)).includes(target));
    app.kill("SIGUSR1");
    await app.said("CLOSED");
    app.kill("SIGKILL");
    await new Promise((resolve) => app.once("exit", resolve));
    assert.ok((await failures(s)).includes(target));
  });
});

test("an app that has quit passes on what it was started with and what it logged", async () => {
  await withSession(async (s) => {
    const app = await launch(s);
    app.kill("SIGTERM");
    await new Promise((resolve) => app.once("exit", resolve));
    assert.deepEqual((await check(s)).failed, []);
  });
});

test("an app listening on the owner's single-instance socket fails", async () => {
  await withSession(async (s) => {
    const owners = socketFor(s.owner.appFolder);
    await launch(s, { socket: owners });
    assert.match(await failures(s), /^lsof: .*inside the owner's single-instance socket$/m);
  });
});

test("the protected paths are the ones the ticket names, and the socket name is the app's", () => {
  const guarded = protectedPaths({ realHome: "/Users/nobody-here", extraProtected: [] });
  const listed = guarded.map((g) => g.path);
  for (const expected of [
    "/Users/nobody-here/Library/Application Support/com.soulsync.desktop",
    "/Users/nobody-here/Library/Caches/com.soulsync.desktop",
    "/Volumes/SSD/MUSIC",
    "/Volumes/SSD/dev/projects/soul-sync/data/songs.db",
  ]) {
    assert.ok(listed.includes(expected), expected);
  }
  // printf '%s' /nonexistent-soulsync/data | shasum -a 256 | cut -c1-16
  assert.equal(socketPathFor("/nonexistent-soulsync/data"), "/tmp/soulsync-141464f7839b9de4.sock");
});

const passes = async (s) => assert.deepEqual((await check(s)).failed, []);

test("the log lines must put the data and cache folders inside the session's data folder", async () => {
  await withSession(async (s) => {
    await launch(s);
    await passes(s);
  });
  const outside = [
    (s) => [overrideLine(s.owner.appFolder), boundLine(socketFor(s.dataDir))],
    (s) => [overrideLine(s.dataDir, path.join(s.base, "elsewhere")), boundLine(socketFor(s.dataDir))],
    (s) => [overrideLine(path.join(s.dataDir, "..", "other data")), boundLine(socketFor(s.dataDir))],
    // A second launch of the same session that went elsewhere.
    (s) => [...s.healthyLog(), overrideLine(path.join(s.base, "elsewhere"))],
  ];
  for (const log of outside) {
    await withSession(async (s) => {
      await launch(s, { log: log(s) });
      assert.match(await failures(s), /^log: .*outside the session's data folder/m);
    });
  }
});

test("under the override a missing log line fails, whether it names the folders or the socket", async () => {
  await withSession(async (s) => {
    await launch(s, { log: [boundLine(socketFor(s.dataDir))] });
    assert.match(await failures(s), /^log: no "data folder override active" line/m);
  });
  await withSession(async (s) => {
    await launch(s, { log: [overrideLine(s.dataDir)] });
    assert.match(await failures(s), /^log: no "single-instance guard bound" line/m);
  });
});

test("without the override the isolated HOME passes, and an override line or another socket fails", async () => {
  const isolated = { testData: false };
  await withSession(async (s) => {
    await launch(s);
    const result = await check(s);
    assert.deepEqual(result.failed, []);
    assert.ok(result.passed.some((line) => line.includes(s.isoHome)));
  }, isolated);
  await withSession(async (s) => {
    await launch(s, { log: [overrideLine(s.dataDir), ...s.healthyLog()] });
    assert.match(await failures(s), /^log: .*override is active in a session without one/m);
  }, isolated);
  await withSession(async (s) => {
    await launch(s, { log: [boundLine(socketFor(path.join(s.base, "elsewhere")))] });
    assert.match(await failures(s), /^socket: /m);
  }, isolated);
});

test("an app that bound the owner's single-instance socket fails by its log line", async () => {
  await withSession(async (s) => {
    await launch(s, { log: [overrideLine(s.dataDir), boundLine(socketFor(s.owner.appFolder))] });
    assert.match(await failures(s), /^socket: .*the one of the owner's data folder/m);
  });
});

test("a second instance's log line is held to the same folders", async () => {
  await withSession(async (s) => {
    await launch(s);
    s.writeLog([overrideLine(s.owner.appFolder)], "second-instance.log");
    assert.match(await failures(s), /^log: second-instance.log.*outside/m);
  });
});

test("the app must be started with the isolated HOME, the verify limit and no other data folder", async () => {
  const wrong = [
    [{ testData: true }, (s) => ({ HOME: s.owner.appFolder })],
    [{ testData: true }, (s) => ({ CFFIXED_USER_HOME: s.base })],
    [{ testData: true }, (s) => ({ SOULSYNC_VERIFY_ROOT_LIMIT: s.base })],
    [{ testData: true }, (s) => ({ SOULSYNC_DATA_DIR: s.owner.appFolder })],
    [{ testData: false }, (s) => ({ SOULSYNC_DATA_DIR: s.base })],
  ];
  for (const [options, override] of wrong) {
    await withSession(async (s) => {
      const changed = override(s);
      Object.assign(s.env, changed);
      await launch(s);
      const [name] = Object.keys(changed);
      assert.match(await failures(s), new RegExp(`^environment: .*${name}`, "m"));
    }, options);
  }
});

test("a running app whose environment differs from the record fails", async () => {
  await withSession(async (s) => {
    await launch(s, { extraEnv: { HOME: s.base } });
    assert.match(await failures(s), /^environment: the running app .*HOME/m);
  });
  await withSession(async (s) => {
    await launch(s, { extraEnv: { SOULSYNC_DATA_DIR: s.base } });
    assert.match(await failures(s), /^environment: the running app .*SOULSYNC_DATA_DIR/m);
  }, { testData: false });
});

test("an app with no launch record fails, and a session that launched no app passes", async () => {
  await withSession(async (s) => {
    const app = await s.spawnApp();
    s.writeState({ APP_PID: String(app.pid) });
    s.writeLog(s.healthyLog());
    assert.match(await failures(s), /^environment: no launch record/m);
  });
  await withSession(async (s) => {
    s.writeState();
    await passes(s);
  });
});

test("the evidence holds the environment, log lines and open paths, and nothing else of the app", async () => {
  await withSession(async (s) => {
    const mine = s.file(s.dataDir, "library.db");
    s.env.MADE_UP_API_KEY = "made-up-key-5521";
    await launch(s, { open: [mine], log: [...s.healthyLog(), logLine("slskd said made-up-key-5521")] });
    await passes(s);
    const read = (name) => fs.readFileSync(path.join(s.evidenceDir, name), "utf8");
    assert.ok(read("isolation-environment.jsonl").includes(s.isoHome));
    assert.ok(read("isolation-log-lines.txt").includes(`data_dir=${s.dataDir}`));
    assert.ok(read("isolation-lsof.tsv").includes(`\tnode\t${mine}\n`));
    for (const name of fs.readdirSync(s.evidenceDir)) {
      assert.ok(!read(name).includes("made-up-key-5521"), name);
    }
  });
});
