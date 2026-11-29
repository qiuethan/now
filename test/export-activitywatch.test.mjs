import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("exporter leaves the previous snapshot and remote variable untouched when the watcher stops", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "now-export-test-"));
  try {
    const output = path.join(dir, "summary.json");
    const marker = path.join(dir, "published");
    const preload = path.join(dir, "fetch.mjs");
    fs.writeFileSync(preload, `
      globalThis.fetch = async (url) => {
        if (url.endsWith('/info')) return Response.json({ hostname: 'fixture' });
        if (url.endsWith('/buckets')) return Response.json({
          'aw-watcher-window_fixture': { client: 'aw-watcher-coding', type: 'currentwindow' },
          'aw-watcher-afk_fixture': { client: 'aw-watcher-coding', type: 'afkstatus' },
        });
        const afk = url.includes('aw-watcher-afk');
        const state = process.env.TRACKER_STATE;
        const timestamp = new Date(Date.now() - (state === 'stopped' ? 86400000 : 0)).toISOString();
        return Response.json(afk && state !== 'missing' ? [{ timestamp, duration: 0, data: { status: 'afk' } }] : []);
      };
    `);
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\ncat > "$PUBLISH_MARKER"\n`, { mode: 0o755 });
    const run = (state) => spawnSync(process.execPath, ["--import", preload,
      fileURLToPath(new URL("../scripts/export-activitywatch.mjs", import.meta.url)),
      "--publish", "--repo", "fixture/now", "--output", output], {
      encoding: "utf8", env: { ...process.env, TRACKER_STATE: state, PUBLISH_MARKER: marker, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    });
    fs.writeFileSync(output, "previous good snapshot\n");
    for (const state of ["stopped", "missing"]) {
      const result = run(state);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /no recent heartbeat/);
      assert.equal(fs.readFileSync(output, "utf8"), "previous good snapshot\n");
      assert.equal(fs.existsSync(marker), false);
      assert.equal(fs.existsSync(`${output}.tmp`), false);
    }
    // A live but idle tracker is healthy even with no coding events at all.
    const result = run("idle");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(output, "utf8")).days, []);
    assert.equal(fs.readFileSync(marker, "utf8"), fs.readFileSync(output, "utf8"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("exporter discovers coding buckets across hostname changes and preserves history without double-counting", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "now-renamed-host-"));
  try {
    const output = path.join(dir, "summary.json");
    const preload = path.join(dir, "fetch.mjs");
    fs.writeFileSync(preload, `
      const now = Date.now();
      const event = (ago, duration, data) => ({ timestamp: new Date(now - ago * 1000).toISOString(), duration, data });
      globalThis.fetch = async (url) => {
        const route = new URL(url).pathname;
        if (route.endsWith('/info')) return Response.json({ hostname: 'renamed-host' });
        const hosts = process.env.MIGRATED === 'yes' ? ['original-host', 'renamed-host'] : ['original-host'];
        if (route.endsWith('/buckets')) return Response.json(Object.fromEntries([
          ...hosts.flatMap(host => [
            ['aw-watcher-window_' + host, { client: host === 'original-host' ? 'aw-watcher-window' : 'aw-watcher-coding', type: 'currentwindow' }],
            ['aw-watcher-afk_' + host, { client: host === 'original-host' ? 'aw-watcher-afk' : 'aw-watcher-coding', type: 'afkstatus' }],
          ]),
          ['aw-watcher-window_unrelated', { client: 'other', type: 'app.editor.activity' }],
          ['aw-watcher-afk_unrelated', { client: 'other', type: 'afkstatus' }],
          ['aw-watcher-vscode_original-host', { client: 'aw-watcher-vscode', type: 'app.editor.activity' }],
        ]));
        const id = decodeURIComponent(route.split('/')[4]);
        if (!hosts.some(host => id === 'aw-watcher-window_' + host || id === 'aw-watcher-afk_' + host)) {
          return Response.json({}, { status: 404 });
        }
        const afk = id.startsWith('aw-watcher-afk_');
        const data = afk ? { status: 'not-afk' } : { app: 'Orca', title: '', activity_session: 'private-session' };
        return Response.json([
          event(600, 600, data),
          ...(id.endsWith('original-host') ? [event(86400, 300, data)] : []),
        ]);
      };
    `);
    for (const migrated of ['no', 'yes']) {
      const result = spawnSync(process.execPath, ['--import', preload,
        fileURLToPath(new URL('../scripts/export-activitywatch.mjs', import.meta.url)), '--output', output], {
        encoding: 'utf8', env: { ...process.env, MIGRATED: migrated },
      });
      assert.equal(result.status, 0, result.stderr);
      const text = fs.readFileSync(output, 'utf8');
      const summary = JSON.parse(text);
      assert.equal(summary.days.reduce((n, day) => n + day.orca_seconds, 0), 900);
      assert.doesNotMatch(text, /host|session|title|unrelated|project/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
