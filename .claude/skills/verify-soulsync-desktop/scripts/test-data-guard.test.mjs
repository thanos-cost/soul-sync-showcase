import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_TEST_DATA_DIR,
  assertFreshInstallDataDir,
  checkTestDataSafety,
  findSessionSlskdOrphans,
  inspectAppDatabase,
  prepareTestDataDestRoot,
  validateTestDataDir,
} from "./test-data-guard.mjs";

function runSql(dbPath, sql) {
  execFileSync("/usr/bin/sqlite3", ["-batch", dbPath, sql], { stdio: "pipe" });
}

function makeSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "soulsync-test-data-guard-"));
  const verifyDir = path.join(base, "soulsync-verify");
  const isoHome = path.join(verifyDir, "home");
  const libraryDir = path.join(verifyDir, "library");
  const dataDir = path.join(base, "persistent-testdata");
  const fakeMusicRoot = path.join(base, "FakeMusic", "MUSIC");
  const fakeMusicSub = path.join(fakeMusicRoot, "SoulseekSync");
  const fakeHome = path.join(base, "FakeHome");
  const fakeHomeLibrary = path.join(fakeHome, "Library");

  fs.mkdirSync(isoHome, { recursive: true });
  fs.mkdirSync(libraryDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(fakeMusicSub, { recursive: true });
  fs.mkdirSync(fakeHomeLibrary, { recursive: true });

  const sentinelUuid = "11111111-2222-3333-4444-555555555555";
  fs.writeFileSync(
    path.join(libraryDir, ".soulsync-dest"),
    JSON.stringify({ volume_uuid: sentinelUuid, created_at: "2026-12-06T00:00:00Z" }, null, 2) +
      "\n"
  );

  return {
    base,
    verifyDir,
    isoHome,
    libraryDir,
    dataDir,
    sentinelUuid,
    fakeMusicRoot,
    fakeMusicSub,
    fakeHome,
    fakeHomeLibrary,
    opts() {
      return {
        verifyDir,
        isoHome,
        libraryDir,
        musicRoot: fakeMusicRoot,
        realHome: fakeHome,
      };
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

function createSchemaWithSettings(dbPath) {
  runSql(
    dbPath,
    `CREATE TABLE files (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       abs_path TEXT NOT NULL UNIQUE,
       inode INTEGER NOT NULL,
       size_bytes INTEGER NOT NULL,
       mtime_ns INTEGER NOT NULL
     );
     CREATE TABLE settings (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL,
       updated_at TEXT NOT NULL
     );`
  );
}

test("validateTestDataDir accepts scratch folders and rejects forbidden or overlapping paths", () => {
  const s = makeSandbox();
  try {
    assert.equal(DEFAULT_TEST_DATA_DIR, "/Volumes/SSD/dev/soulsync-testdata");

    const okExisting = validateTestDataDir(s.dataDir, s.opts());
    assert.equal(okExisting, fs.realpathSync.native(s.dataDir));

    const plannedNew = path.join(s.base, "brand-new", "testdata");
    assert.equal(
      validateTestDataDir(plannedNew, s.opts()),
      path.join(fs.realpathSync.native(s.base), "brand-new", "testdata")
    );

    // Inside verifyDir but outside isoHome and libraryDir is allowed.
    const insideVerifySeparate = path.join(s.verifyDir, "testdata");
    assert.equal(
      validateTestDataDir(insideVerifySeparate, s.opts()),
      path.join(fs.realpathSync.native(s.verifyDir), "testdata")
    );

    // Forbidden music root, real home, real ~/Library, and symlinks into them are refused.
    const musicLink = path.join(s.base, "music-link");
    const homeLibLink = path.join(s.base, "homelib-link");
    fs.symlinkSync(s.fakeMusicRoot, musicLink);
    fs.symlinkSync(s.fakeHomeLibrary, homeLibLink);

    assert.throws(() => validateTestDataDir(s.fakeMusicRoot, s.opts()), /music library/i);
    assert.throws(() => validateTestDataDir(s.fakeMusicSub, s.opts()), /music library/i);
    assert.throws(() => validateTestDataDir(musicLink, s.opts()), /music library/i);
    assert.throws(() => validateTestDataDir(s.fakeHome, s.opts()), /real home/i);
    assert.throws(() => validateTestDataDir(s.fakeHomeLibrary, s.opts()), /real home/i);
    assert.throws(() => validateTestDataDir(homeLibLink, s.opts()), /real home/i);

    // Overlapping isoHome, libraryDir, or verifyDir itself is refused.
    assert.throws(() => validateTestDataDir(s.isoHome, s.opts()), /isolated home/i);
    assert.throws(() => validateTestDataDir(path.join(s.isoHome, "sub"), s.opts()), /isolated home/i);
    assert.throws(() => validateTestDataDir(s.libraryDir, s.opts()), /test library/i);
    assert.throws(() => validateTestDataDir(path.join(s.libraryDir, "sub"), s.opts()), /test library/i);
    assert.throws(() => validateTestDataDir(s.verifyDir, s.opts()), /isolated home|test library/i);

    // Invalid paths fail closed.
    for (const bad of ["", "   ", "/", "relative/dir", "\0/tmp"]) {
      assert.throws(() => validateTestDataDir(bad, s.opts()), /refused/i);
    }
  } finally {
    s.cleanup();
  }
});

test("checkTestDataSafety rejects unmigrated library.db with files rows, music roots, symlinks, and corrupt DBs", () => {
  const s = makeSandbox();
  try {
    // Fresh empty data dir passes.
    const freshCheck = checkTestDataSafety(s.dataDir, s.opts());
    assert.equal(freshCheck.db.exists, false);

    // 1. Pre-Phase-1 DB (files table with rows, no settings table) and no config.json -> refused.
    const legacyDir = path.join(s.base, "legacy-no-settings-table");
    fs.mkdirSync(legacyDir, { recursive: true });
    runSql(
      path.join(legacyDir, "library.db"),
      `CREATE TABLE files (id INTEGER PRIMARY KEY, abs_path TEXT NOT NULL UNIQUE);
       INSERT INTO files (abs_path) VALUES ('/tmp/a.flac');`
    );
    assert.throws(
      () => checkTestDataSafety(legacyDir, s.opts()),
      /files.*settings|unmigrated/i
    );

    // 2. DB with files rows and empty settings table and no config.json -> refused.
    const emptySettingsDir = path.join(s.base, "empty-settings");
    fs.mkdirSync(emptySettingsDir, { recursive: true });
    const emptySettingsDb = path.join(emptySettingsDir, "library.db");
    createSchemaWithSettings(emptySettingsDb);
    runSql(
      emptySettingsDb,
      "INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ('/tmp/a.flac', 1, 10, 1);"
    );
    assert.throws(
      () => checkTestDataSafety(emptySettingsDir, s.opts()),
      /files.*settings|empty/i
    );

    // Doctor mode refuses files rows + empty settings even if config.json exists.
    fs.writeFileSync(
      path.join(emptySettingsDir, "config.json"),
      JSON.stringify({ root_path: fs.realpathSync.native(s.libraryDir) })
    );
    assert.throws(
      () => checkTestDataSafety(emptySettingsDir, { ...s.opts(), requirePopulatedSettings: true }),
      /files.*settings|empty/i
    );

    // 3. DB with files rows, non-empty settings, but missing library.roots_migrated and no config.json -> refused.
    const noMarkerDir = path.join(s.base, "no-migrated-marker");
    fs.mkdirSync(noMarkerDir, { recursive: true });
    const noMarkerDb = path.join(noMarkerDir, "library.db");
    createSchemaWithSettings(noMarkerDb);
    runSql(
      noMarkerDb,
      `INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ('/tmp/a.flac', 1, 10, 1);
       INSERT INTO settings (key, value, updated_at) VALUES ('engine.built_in_engine', 'false', '2026-12-06T00:00:00Z');`
    );
    assert.throws(
      () => checkTestDataSafety(noMarkerDir, s.opts()),
      /roots_migrated/i
    );

    // 4. DB with library.dest_root or library.share_root pointing at musicRoot -> refused.
    for (const key of ["library.dest_root", "library.share_root"]) {
      const musicDbDir = path.join(s.base, `music-root-${key.replace(/\./g, "-")}`);
      fs.mkdirSync(musicDbDir, { recursive: true });
      const dbPath = path.join(musicDbDir, "library.db");
      createSchemaWithSettings(dbPath);
      runSql(
        dbPath,
        `INSERT INTO settings (key, value, updated_at) VALUES
           ('library.roots_migrated', '1', '2026-12-06T00:00:00Z'),
           ('${key}', '${s.fakeMusicSub}', '2026-12-06T00:00:00Z');`
      );
      assert.throws(() => checkTestDataSafety(musicDbDir, s.opts()), /music library/i);
    }

    // 5. config.json pointing at musicRoot -> refused.
    const badCfgDir = path.join(s.base, "bad-config-json");
    fs.mkdirSync(badCfgDir, { recursive: true });
    fs.writeFileSync(
      path.join(badCfgDir, "config.json"),
      JSON.stringify({ root_path: s.fakeMusicSub })
    );
    assert.throws(() => checkTestDataSafety(badCfgDir, s.opts()), /music library/i);

    // 6. Symlinked library.db -> refused before sqlite3 ever opens it.
    const symlinkDbDir = path.join(s.base, "symlink-db");
    fs.mkdirSync(symlinkDbDir, { recursive: true });
    fs.symlinkSync(emptySettingsDb, path.join(symlinkDbDir, "library.db"));
    assert.throws(() => checkTestDataSafety(symlinkDbDir, s.opts()), /symlink/i);

    // 7. Corrupt non-SQLite library.db -> fails closed.
    const corruptDir = path.join(s.base, "corrupt-db");
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(path.join(corruptDir, "library.db"), "not a sqlite file");
    assert.throws(() => checkTestDataSafety(corruptDir, s.opts()), /library\.db/i);
  } finally {
    s.cleanup();
  }
});

test("prepareTestDataDestRoot leaves a fresh folder without config.json and keeps dest_root consistent across reruns without altering secrets or engine settings", () => {
  const s = makeSandbox();
  try {
    const canonicalLib = fs.realpathSync.native(s.libraryDir);
    const secretsPath = path.join(s.dataDir, "secrets.json");
    fs.writeFileSync(secretsPath, "{}\n", { mode: 0o600 });

    // Run 1: fresh folder. No config.json, because the app's legacy migration would derive a
    // share root from it. up.sh sets the dest root through the app after launch.
    const first = prepareTestDataDestRoot(s.dataDir, s.libraryDir, s.opts());
    assert.equal(first.action, "set_root_after_launch");
    assert.equal(first.destRoot, canonicalLib);
    assert.equal(first.sentinelUuid, s.sentinelUuid);
    assert.equal(fs.existsSync(path.join(s.dataDir, "config.json")), false);
    assert.equal(fs.readFileSync(secretsPath, "utf8"), "{}\n");
    assert.equal(fs.statSync(secretsPath).mode & 0o777, 0o600);

    // Simulate app startup, set-root, and the user turning the built-in engine on.
    const dbPath = path.join(s.dataDir, "library.db");
    createSchemaWithSettings(dbPath);
    runSql(
      dbPath,
      `INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ('${canonicalLib}/Fixture Tone.wav', 1, 100, 1);
       INSERT INTO settings (key, value, updated_at) VALUES
         ('library.dest_root', '${canonicalLib}', '2026-12-06T00:00:00Z'),
         ('library.dest_sentinel_uuid', '${s.sentinelUuid}', '2026-12-06T00:00:00Z'),
         ('library.roots_migrated', '1', '2026-12-06T00:00:00Z'),
         ('engine.built_in_engine', 'true', '2026-12-06T00:00:00Z');`
    );

    // Run 2: already matches -> unchanged, zero edits to library.db or secrets.json.
    const second = prepareTestDataDestRoot(s.dataDir, s.libraryDir, s.opts());
    assert.equal(second.action, "unchanged");

    // Run 3: simulate --fresh-library creating a new sentinel UUID -> syncs only library dest keys,
    // preserving engine.built_in_engine, files, and secrets.json.
    const newUuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    fs.writeFileSync(
      path.join(s.libraryDir, ".soulsync-dest"),
      JSON.stringify({ volume_uuid: newUuid, created_at: "2026-12-06T01:00:00Z" }, null, 2) + "\n"
    );
    const third = prepareTestDataDestRoot(s.dataDir, s.libraryDir, s.opts());
    assert.equal(third.action, "synced_settings");
    assert.equal(third.sentinelUuid, newUuid);

    const inspected = inspectAppDatabase(dbPath);
    assert.equal(inspected.destRoot, canonicalLib);
    assert.equal(inspected.destSentinelUuid, newUuid);
    assert.equal(inspected.rootsMigrated, "1");
    assert.equal(inspected.filesCount, 1);

    const engineSetting = execFileSync(
      "/usr/bin/sqlite3",
      ["-batch", dbPath, "SELECT value FROM settings WHERE key='engine.built_in_engine';"],
      { encoding: "utf8" }
    ).trim();
    assert.equal(engineSetting, "true");
    assert.equal(fs.readFileSync(secretsPath, "utf8"), "{}\n");
    assert.equal(fs.statSync(secretsPath).mode & 0o777, 0o600);
  } finally {
    s.cleanup();
  }
});

test("prepareTestDataDestRoot refuses an unmigrated folder that would run the legacy migration", () => {
  const s = makeSandbox();
  try {
    const canonicalLib = fs.realpathSync.native(s.libraryDir);
    const configPath = path.join(s.dataDir, "config.json");
    const config = JSON.stringify({ root_path: canonicalLib });
    fs.writeFileSync(configPath, config);
    assert.throws(() => prepareTestDataDestRoot(s.dataDir, s.libraryDir, s.opts()), /config\.json/);
    assert.equal(fs.readFileSync(configPath, "utf8"), config);

    createSchemaWithSettings(path.join(s.dataDir, "library.db"));
    runSql(
      path.join(s.dataDir, "library.db"),
      "INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ('/tmp/a.flac', 1, 10, 1);"
    );
    assert.throws(
      () => prepareTestDataDestRoot(s.dataDir, s.libraryDir, s.opts()),
      /config\.json|files row/
    );
  } finally {
    s.cleanup();
  }
});

// The data folder `soulsync import` leaves on a fixture written by `make_import_fixture` with
// `--library-dir "$SOULSYNC_VERIFY_DIR/fixture-library"`: the roots migration marker, the
// fixture's dest root, dest sentinel identifier and share root, engine settings, and `files`
// rows under the fixture dest root.
function makeImportedFixtureFolder(s, { rootsMigrated = true, filesPaths } = {}) {
  const fixtureShare = path.join(s.verifyDir, "fixture-library", "MUSIC");
  const fixtureDest = path.join(fixtureShare, "SoulseekSync");
  fs.mkdirSync(path.join(fixtureDest, "Runs"), { recursive: true });
  const fixtureUuid = "99999999-8888-7777-6666-555555555555";
  fs.writeFileSync(
    path.join(fixtureDest, ".soulsync-dest"),
    JSON.stringify({ volume_uuid: fixtureUuid, created_at: "2026-12-01T00:00:00Z" }) + "\n"
  );
  const canonicalDest = fs.realpathSync.native(fixtureDest);
  const canonicalShare = fs.realpathSync.native(fixtureShare);
  const dataDir = path.join(s.base, "import-fixture", "data-folder");
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "library.db");
  createSchemaWithSettings(dbPath);
  const paths = filesPaths || [
    `${canonicalDest}/Runs/Fixture Artist - written.mp3`,
    `${canonicalDest}/Chill/Fixture Artist - delivered.mp3`,
  ];
  const fileRows = paths
    .map((p, i) => `('${p.replace(/'/g, "''")}', ${i + 1}, 10, 1)`)
    .join(", ");
  const marker = rootsMigrated
    ? `('library.roots_migrated', '1', '2026-12-01T00:00:00Z'),`
    : "";
  runSql(
    dbPath,
    `INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ${fileRows};
     INSERT INTO settings (key, value, updated_at) VALUES
       ${marker}
       ('library.dest_root', '${canonicalDest}', '2026-12-01T00:00:00Z'),
       ('library.dest_sentinel_uuid', '${fixtureUuid}', '2026-12-01T00:00:00Z'),
       ('library.share_root', '${canonicalShare}', '2026-12-01T00:00:00Z'),
       ('engine.built_in_engine', 'true', '2026-12-01T00:00:00Z');`
  );
  return { dataDir, dbPath, fixtureDest, canonicalDest, fixtureUuid };
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

test("prepareTestDataDestRoot keeps an imported fixture folder's dest root inside the verify temp area and writes nothing", () => {
  const s = makeSandbox();
  try {
    const f = makeImportedFixtureFolder(s);
    const before = sha256(f.dbPath);

    checkTestDataSafety(f.dataDir, s.opts());
    const result = prepareTestDataDestRoot(f.dataDir, s.libraryDir, s.opts());
    assert.equal(result.action, "kept_stored_roots");
    assert.equal(result.destRoot, f.canonicalDest);
    assert.equal(result.sentinelUuid, f.fixtureUuid);
    assert.equal(sha256(f.dbPath), before);
    assert.equal(fs.existsSync(path.join(f.dataDir, "config.json")), false);

    // doctor.sh checks the running app against the dest root up.sh kept.
    checkTestDataSafety(f.dataDir, {
      ...s.opts(),
      requirePopulatedSettings: true,
      expectedDestRoot: result.destRoot,
    });
    assert.throws(
      () => checkTestDataSafety(f.dataDir, { ...s.opts(), requirePopulatedSettings: true }),
      /dest_root/
    );
  } finally {
    s.cleanup();
  }
});

test("prepareTestDataDestRoot refuses to keep stored roots that a row, the dest sentinel or the marker does not prove safe", () => {
  const refuses = (setup, pattern) => {
    const s = makeSandbox();
    try {
      const f = setup(s);
      const before = sha256(f.dbPath);
      assert.throws(() => prepareTestDataDestRoot(f.dataDir, s.libraryDir, s.opts()), pattern);
      assert.equal(sha256(f.dbPath), before);
      assert.equal(fs.existsSync(path.join(f.dataDir, "config.json")), false);
    } finally {
      s.cleanup();
    }
  };

  // A files row outside the verify temp area, in the music library, or in its parent.
  refuses(
    (s) => makeImportedFixtureFolder(s, { filesPaths: [path.join(s.base, "elsewhere", "a.mp3")] }),
    /files row.*outside the verify temp area/
  );
  refuses(
    (s) => makeImportedFixtureFolder(s, { filesPaths: [path.join(s.fakeMusicSub, "Chill", "a.mp3")] }),
    /files row.*outside the verify temp area/
  );
  refuses(
    (s) => makeImportedFixtureFolder(s, { filesPaths: [`${fs.realpathSync.native(s.verifyDir)}/../a.mp3`] }),
    /files row.*outside the verify temp area/
  );

  // The share root outside the verify temp area.
  refuses((s) => {
    const f = makeImportedFixtureFolder(s);
    const outside = path.join(s.base, "outside-share");
    fs.mkdirSync(outside);
    runSql(f.dbPath, `UPDATE settings SET value = '${outside}' WHERE key = 'library.share_root';`);
    return f;
  }, /outside the verify temp area/);

  // The dest sentinel no longer carries the stored identifier.
  refuses((s) => {
    const f = makeImportedFixtureFolder(s);
    runSql(f.dbPath, "UPDATE settings SET value = 'other-uuid' WHERE key = 'library.dest_sentinel_uuid';");
    return f;
  }, /dest sentinel/);

  // The fixture as #119 first built it: files rows and roots, no roots migration marker.
  refuses((s) => makeImportedFixtureFolder(s, { rootsMigrated: false }), /roots_migrated/);
});

test("a stored dest root outside the verify temp area is never kept, and an empty settings table with files rows outside it is refused", () => {
  const s = makeSandbox();
  try {
    const f = makeImportedFixtureFolder(s);
    const outsideDest = path.join(s.base, "outside-dest");
    fs.mkdirSync(outsideDest);
    fs.writeFileSync(
      path.join(outsideDest, ".soulsync-dest"),
      JSON.stringify({ volume_uuid: f.fixtureUuid, created_at: "2026-12-01T00:00:00Z" }) + "\n"
    );
    runSql(
      f.dbPath,
      `UPDATE settings SET value = '${fs.realpathSync.native(outsideDest)}' WHERE key = 'library.dest_root';`
    );
    const result = prepareTestDataDestRoot(f.dataDir, s.libraryDir, s.opts());
    assert.equal(result.action, "synced_settings");
    assert.equal(result.destRoot, fs.realpathSync.native(s.libraryDir));
    assert.equal(inspectAppDatabase(f.dbPath).destRoot, fs.realpathSync.native(s.libraryDir));

    const emptyDir = path.join(s.base, "empty-settings-outside");
    fs.mkdirSync(emptyDir);
    const emptyDb = path.join(emptyDir, "library.db");
    createSchemaWithSettings(emptyDb);
    runSql(
      emptyDb,
      `INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ('${path.join(s.fakeMusicSub, "a.flac")}', 1, 10, 1);`
    );
    const before = sha256(emptyDb);
    assert.throws(() => checkTestDataSafety(emptyDir, s.opts()), /empty or missing settings/);
    assert.throws(() => prepareTestDataDestRoot(emptyDir, s.libraryDir, s.opts()), /empty or missing settings/);
    assert.equal(sha256(emptyDb), before);
  } finally {
    s.cleanup();
  }
});

test("the test data folder stays separate from a verify folder on the same volume", () => {
  const s = makeSandbox();
  try {
    // The live-window layout: data in .../soulsync-testdata, verify folder in a cargo target.
    const dataDir = path.join(s.base, "dev", "soulsync-testdata");
    const verifyDir = path.join(s.base, "dev", "cargo-targets", "ticket", "verify");
    fs.mkdirSync(dataDir, { recursive: true });
    const layout = (verify) => ({
      ...s.opts(),
      isoHome: path.join(verify, "home"),
      libraryDir: path.join(verify, "library"),
    });
    assert.equal(validateTestDataDir(dataDir, layout(verifyDir)), fs.realpathSync.native(dataDir));

    // A verify folder inside the data folder would put the test library in it.
    assert.throws(() => validateTestDataDir(dataDir, layout(path.join(dataDir, "verify"))), /overlaps/);
    assert.throws(() => validateTestDataDir(dataDir, layout(dataDir)), /overlaps/);
  } finally {
    s.cleanup();
  }
});

test("findSessionSlskdOrphans identifies matching pid-file, env, and binary processes while ignoring unrelated ones", () => {
  const dataDir = "/Volumes/SSD/dev/cargo-targets/sc-p2-t69/testdata";
  const targetDir = "/Volumes/SSD/dev/cargo-targets/sc-p2-t67";

  // Clean: no matching processes.
  assert.deepEqual(
    findSessionSlskdOrphans({
      pidRecord: null,
      processes: [
        { pid: 400, command: "/usr/bin/other-app HOME=/tmp" },
        { pid: 401, command: "/other/slskd SLSKD_APP_DIR=/other/dir/slskd" },
      ],
      dataDir,
      targetDir,
    }),
    []
  );

  // Stale pidRecord whose PID was recycled to a non-slskd executable is ignored.
  assert.deepEqual(
    findSessionSlskdOrphans({
      pidRecord: { pid: 500, executable_path: `${targetDir}/slskd-helper/slskd` },
      processes: [{ pid: 500, command: "/usr/bin/sleep 10" }],
      dataDir,
      targetDir,
    }),
    []
  );

  // Matches via SLSKD_APP_DIR even without slskd.pid.
  const byEnv = findSessionSlskdOrphans({
    pidRecord: null,
    processes: [
      {
        pid: 601,
        command: `/custom/slskd --no-logo SLSKD_APP_DIR=${dataDir}/slskd HOME=/tmp`,
      },
    ],
    dataDir,
    targetDir,
  });
  assert.equal(byEnv.length, 1);
  assert.equal(byEnv[0].pid, 601);

  // Matches via pidRecord when live executable matches.
  const byPid = findSessionSlskdOrphans({
    pidRecord: { pid: 702, executable_path: "/custom/bin/slskd" },
    processes: [{ pid: 702, command: "/custom/bin/slskd" }],
    dataDir,
    targetDir,
  });
  assert.equal(byPid.length, 1);
  assert.equal(byPid[0].pid, 702);
});

test("up.sh --test-data rejects unsafe data-dir, --data-dir without --test-data, and unmigrated library.db before launch", () => {
  const s = makeSandbox();
  const upSh = path.join(path.dirname(fileURLToPath(import.meta.url)), "up.sh");
  try {
    // --data-dir without --test-data fails loudly.
    assert.throws(
      () =>
        execFileSync("bash", [upSh, "--no-build", "--data-dir", s.dataDir], {
          env: { ...process.env, SOULSYNC_VERIFY_DIR: s.verifyDir },
          stdio: "pipe",
        }),
      (err) => err && err.status !== 0 && /--test-data/i.test(String(err.stderr))
    );

    // --test-data with synthetic unmigrated library.db (files rows, empty settings, no config.json)
    // fails loudly BEFORE writing config.json or launching the app.
    const badDbDir = path.join(s.base, "bad-unmigrated-testdata");
    fs.mkdirSync(badDbDir, { recursive: true });
    const badDb = path.join(badDbDir, "library.db");
    createSchemaWithSettings(badDb);
    runSql(
      badDb,
      "INSERT INTO files (abs_path, inode, size_bytes, mtime_ns) VALUES ('/tmp/x.mp3', 1, 10, 1);"
    );
    assert.throws(
      () =>
        execFileSync("bash", [upSh, "--no-build", "--test-data", "--data-dir", badDbDir], {
          env: { ...process.env, SOULSYNC_VERIFY_DIR: s.verifyDir },
          stdio: "pipe",
        }),
      (err) => err && err.status !== 0 && /files.*settings|unmigrated/i.test(String(err.stderr))
    );
    assert.equal(fs.existsSync(path.join(badDbDir, "config.json")), false);

    // doctor.sh --check-data-dir fails loudly on the same synthetic unmigrated library.db.
    const doctorSh = path.join(path.dirname(fileURLToPath(import.meta.url)), "doctor.sh");
    assert.throws(
      () =>
        execFileSync("bash", [doctorSh, "--check-data-dir", badDbDir], {
          env: { ...process.env, SOULSYNC_VERIFY_DIR: s.verifyDir },
          stdio: "pipe",
        }),
      (err) => err && err.status !== 0 && /FAIL:.*files.*settings/i.test(String(err.stdout))
    );

    // --test-data with symlink to real ~/Library fails before creating any subfolder.
    const homeLibLink = path.join(s.base, "link-real-lib");
    fs.symlinkSync(path.join(os.homedir(), "Library"), homeLibLink);
    const badTarget = path.join(homeLibLink, "soulsync-should-never-exist");
    assert.throws(
      () =>
        execFileSync("bash", [upSh, "--no-build", "--test-data", "--data-dir", badTarget], {
          env: { ...process.env, SOULSYNC_VERIFY_DIR: s.verifyDir },
          stdio: "pipe",
        }),
      (err) => err && err.status !== 0
    );
  } finally {
    s.cleanup();
  }
});

test("assertFreshInstallDataDir takes a new or empty folder and refuses the shared folder, folders around or inside it, and folders with files", () => {
  const s = makeSandbox();
  try {
    const shared = path.join(s.base, "outer", "shared-testdata");
    fs.mkdirSync(shared, { recursive: true });
    const opts = { ...s.opts(), sharedDataDir: shared };

    const fresh = path.join(s.base, "fresh");
    const canonicalFresh = path.join(fs.realpathSync(s.base), "fresh");
    assert.equal(assertFreshInstallDataDir(fresh, opts), canonicalFresh);
    assert.equal(fs.existsSync(fresh), false, "the check creates nothing");
    fs.mkdirSync(fresh);
    assert.equal(assertFreshInstallDataDir(fresh, opts), canonicalFresh);

    for (const refused of [shared, shared + "/", path.join(shared, "inner"), path.dirname(shared)]) {
      assert.throws(() => assertFreshInstallDataDir(refused, opts), /never runs on the shared test data folder/, refused);
    }

    fs.writeFileSync(path.join(fresh, "library.db"), "");
    assert.throws(() => assertFreshInstallDataDir(fresh, opts), /not a fresh install.*library\.db/);
    assert.deepEqual(fs.readdirSync(fresh), ["library.db"]);

    // The real shared folder is refused by default whether or not this Mac has it mounted.
    assert.throws(
      () => assertFreshInstallDataDir(DEFAULT_TEST_DATA_DIR + "/", { ...s.opts() }),
      /never runs on the shared test data folder/
    );
  } finally {
    s.cleanup();
  }
});

test("checkTestDataSafety with allowUnsetDestRoot accepts an app database that has no dest root yet, and nothing else", () => {
  const s = makeSandbox();
  try {
    const dbPath = path.join(s.dataDir, "library.db");
    const required = { ...s.opts(), requirePopulatedSettings: true, expectedDestRoot: s.libraryDir };

    // No app database: refused even for a fresh install, because the app creates it at launch.
    assert.throws(() => checkTestDataSafety(s.dataDir, { ...required, allowUnsetDestRoot: true }), /app database missing/);

    createSchemaWithSettings(dbPath);
    // Without the option an empty settings table and an unset dest root are refused, as before.
    assert.throws(() => checkTestDataSafety(s.dataDir, required), /settings table is empty/);
    assert.doesNotThrow(() => checkTestDataSafety(s.dataDir, { ...required, allowUnsetDestRoot: true }));

    runSql(dbPath, "INSERT INTO settings (key, value, updated_at) VALUES ('ui.onboarding_completed', 'false', 'now');");
    assert.throws(() => checkTestDataSafety(s.dataDir, required), /dest_root is unset/);
    assert.doesNotThrow(() => checkTestDataSafety(s.dataDir, { ...required, allowUnsetDestRoot: true }));

    // A dest root that is set must still be the session's library, and never the music library.
    const other = path.join(s.base, "elsewhere");
    fs.mkdirSync(other);
    runSql(dbPath, `INSERT INTO settings (key, value, updated_at) VALUES ('library.dest_root', '${other}', 'now');`);
    assert.throws(
      () => checkTestDataSafety(s.dataDir, { ...required, allowUnsetDestRoot: true }),
      /library\.dest_root .* expected/
    );
    runSql(dbPath, `UPDATE settings SET value = '${s.fakeMusicSub}' WHERE key = 'library.dest_root';`);
    assert.throws(
      () => checkTestDataSafety(s.dataDir, { ...required, allowUnsetDestRoot: true }),
      /references the music library/
    );
    runSql(dbPath, `UPDATE settings SET value = '${s.libraryDir}' WHERE key = 'library.dest_root';`);
    assert.doesNotThrow(() => checkTestDataSafety(s.dataDir, { ...required, allowUnsetDestRoot: true }));
  } finally {
    s.cleanup();
  }
});
