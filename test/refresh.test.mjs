import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readWriting } from "../scripts/substack.mjs";
import { refreshNow } from "../scripts/refresh-now.mjs";

const feed = "https://example.substack.com/feed";
const now = "2026-12-02T04:00:00.000Z";
const post = { title: "New essay", url: "https://example.substack.com/p/essay", published_at: null, excerpt: "Public preview" };
const data = { feed_url: feed, posts: [post], fetched_at: "2026-12-02T03:55:00.000Z" };
const xml = `<rss><channel><item><title>${post.title}</title><link>${post.url}</link><description>${post.excerpt}</description></item></channel></rss>`;
afterEach(() => mock.restoreAll());

test("writing keeps the source time, selects the newest matching feed and expires failed reads", async () => {
  const fetcher = mock.method(globalThis, "fetch", async () => new Response("", { status: 403 }));
  const read = (synced, cached = null) => readWriting(feed, 5, JSON.stringify(synced), cached, now, 30);
  assert.deepEqual(await read(data), { ...data, stale: false });
  assert.equal(fetcher.mock.callCount(), 0);
  const old = { ...data, fetched_at: "2026-12-01T04:00:00Z" };
  assert.deepEqual(await read(old), { ...old, stale: true });
  assert.deepEqual(await read(old, data), { ...data, stale: true });
  assert.equal(await read({ ...data, feed_url: "https://wrong.example/feed" }), null);
  assert.equal(await read({ ...data, fetched_at: "2026-10-01T00:00:00Z" }), null);
});

function github(snapshot, status = "completed") {
  const actions = [];
  return { actions, gh: (args, input) => {
    if (args[0] === "api") return JSON.stringify(args.at(-1).includes("config/now.json") ? { substack_url: feed } : snapshot);
    actions.push({ command: args[0], input });
    if (args[0] === "run") return JSON.stringify([{ status }]);
  } };
}

test("the Mac publishes the public feed, skips current work, and dispatches overdue or changed pages", async () => {
  mock.method(globalThis, "fetch", async () => new Response(xml));
  for (const [last_updated, writing, status, expected] of [
    [now, [post], "completed", ["variable"]],
    [now, [], "completed", ["variable", "run", "workflow"]],
    ["2026-12-02T02:55:00Z", [post], "completed", ["variable", "run", "workflow"]],
    [null, [], "queued", ["variable", "run"]],
  ]) {
    const { gh, actions } = github({ last_updated, writing }, status);
    await refreshNow("owner/repo", gh, new Date(now));
    assert.deepEqual(actions.map(a => a.command), expected);
    assert.deepEqual(JSON.parse(actions[0].input), { ...data, fetched_at: now });
  }
});

test("a failed RSS read leaves the last feed in place and still triggers the overdue workflow", async () => {
  mock.method(globalThis, "fetch", async () => new Response("", { status: 403 }));
  const { gh, actions } = github({ last_updated: "2026-12-01T00:00:00Z", writing: [post] });
  await assert.rejects(refreshNow("owner/repo", gh, new Date(now)), /403/);
  assert.deepEqual(actions.map(a => a.command), ["run", "workflow"]);
});
