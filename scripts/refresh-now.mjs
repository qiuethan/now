import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { fetchSubstack } from "./substack.mjs";

// Keep this job independent of the activity tracker. Pausing tracking should
// leave both public writing and GitHub contributions able to refresh.
export async function refreshNow(repo, gh, now = new Date()) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Expected OWNER/REPO");
  const read = file => JSON.parse(gh(["api", "-H", "Accept: application/vnd.github.raw+json",
    `repos/${repo}/contents/${file}?ref=main`]));
  const config = read("config/now.json");
  let writing;
  let writingError;
  if (config.substack_url) {
    try {
      writing = await fetchSubstack(config.substack_url, config.settings?.max_posts ?? 5);
      gh(["variable", "set", "SUBSTACK_SUMMARY", "--repo", repo],
        JSON.stringify({ ...writing, fetched_at: now.toISOString() }));
    } catch (error) {
      writingError = error;
    }
  }
  const snapshot = read("public/snapshot.json");
  const age = now.getTime() - Date.parse(snapshot.last_updated);
  const current = age >= 0 && age < 55 * 60_000;
  const changed = writing && !writingError && JSON.stringify(writing.posts) !== JSON.stringify(snapshot.writing);
  if (!current || changed) {
    const [latest] = JSON.parse(gh(["run", "list", "--repo", repo, "--workflow", "update.yml",
      "--branch", "main", "--limit", "1", "--json", "status"]));
    if (!latest || latest.status === "completed") {
      gh(["workflow", "run", "update.yml", "--repo", repo, "--ref", "main"]);
      console.log(`${now.toISOString()} Requested a page refresh`);
    }
  }
  if (writingError) throw writingError;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await refreshNow(process.argv[2], (args, input) =>
      execFileSync("gh", args, { input, timeout: 45_000, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }));
  } catch (error) {
    console.error(`${new Date().toISOString()} Refresh check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
