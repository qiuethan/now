// Read the public RSS preview for each post, including subscriber-only posts.
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/g, " ")
    .replace(/&hellip;/g, "…")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&"); // last, so we never double-decode
}

// Pull one tag's text out of an <item> block, unwrapping CDATA if present.
function rssTag(block, tag) {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  if (!match) return "";
  const cdata = match[1].trim().match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return (cdata ? cdata[1] : match[1]).trim();
}

// Strip HTML to a plain-text excerpt, truncated on a word boundary.
function excerptFrom(html, maxLen = 220) {
  const text = decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  if (text.length <= maxLen) return text;
  const cut = text.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + "…";
}

function feedAddress(url) {
  const base = url.replace(/\/+$/, "");
  return base.endsWith("/feed") ? base : base + "/feed";
}

export async function fetchSubstack(url, max) {
  const feedUrl = feedAddress(url);
  const res = await fetch(feedUrl, {
    signal: AbortSignal.timeout(30_000),
    headers: {
      "User-Agent": "now-page RSS reader (+https://now.ethanqiu.ca)",
      Accept: "application/rss+xml, application/xml",
    },
  });
  if (!res.ok) throw new Error(`Substack feed returned ${res.status}`);
  const xml = await res.text();
  const posts = [];
  for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)) {
    const block = m[0];
    const ts = Date.parse(rssTag(block, "pubDate"));
    const body = rssTag(block, "content:encoded") || rssTag(block, "description");
    posts.push({
      title: decodeEntities(rssTag(block, "title")),
      url: rssTag(block, "link"),
      published_at: Number.isNaN(ts) ? null : new Date(ts).toISOString(),
      excerpt: excerptFrom(body),
    });
  }
  if (posts.length === 0) throw new Error("no items found in feed");
  posts.sort((a, b) => (b.published_at ? Date.parse(b.published_at) : 0) - (a.published_at ? Date.parse(a.published_at) : 0));
  return { feed_url: feedUrl, posts: posts.slice(0, max) };
}

// A successful Mac sync carries the time the feed was actually read.
// Re-running the generator must never advance an old feed's timestamp.
export async function readWriting(url, max, summary, cached, now, maxStaleDays) {
  if (!url) return null;
  const feedUrl = feedAddress(url);
  let synced;
  try {
    synced = summary && JSON.parse(summary);
  } catch {
    console.warn("Ignoring malformed Substack summary");
  }
  const validPost = post =>
    typeof post?.title === "string" && typeof post.url === "string" && /^https?:\/\//i.test(post.url) &&
    typeof post.excerpt === "string" && (post.published_at === null || Number.isFinite(Date.parse(post.published_at)));
  const candidates = [synced, cached].filter(data =>
    data?.feed_url === feedUrl && Date.parse(data.fetched_at) <= Date.parse(now) &&
    Array.isArray(data.posts) && data.posts.length && data.posts.every(validPost)
  ).sort((a, b) => Date.parse(b.fetched_at) - Date.parse(a.fetched_at));
  const latest = candidates[0];
  const age = latest ? Date.parse(now) - Date.parse(latest.fetched_at) : Infinity;
  const expired = age > maxStaleDays * 86_400_000;
  const recentlySynced = latest && latest === synced && age < 3_600_000 && !expired;
  if (!recentlySynced) {
    try {
      return { ...await fetchSubstack(url, max), fetched_at: now, stale: false };
    } catch (error) {
      console.warn(`Substack fetch failed: ${error.message}`);
    }
  }
  if (!latest || expired) return null;
  const posts = latest.posts.slice(0, max).map(({ title, url, published_at, excerpt }) =>
    ({ title, url, published_at, excerpt }));
  return { feed_url: feedUrl, posts, fetched_at: latest.fetched_at, stale: !recentlySynced };
}
