/**
 * Offline check that the pages (settings in shared.js) and the backend use the same Google
 * client ID. If they differ, every sign-in is refused with "auth_required",
 * because Google's token names the page's client ID and the backend compares
 * it with its own.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO = path.join(__dirname, "..", "..");

/** Reads the client ID string out of a source file with the given pattern. */
function readClientId(file, pattern) {
  const source = fs.readFileSync(path.join(REPO, file), "utf8");
  const match = source.match(pattern);
  assert.ok(match, `could not find the client ID in ${file}`);
  return match[1];
}

test("shared.js and backend/Code.gs use the same Google client ID", () => {
  const page = readClientId("shared.js", /^const GOOGLE_CLIENT_ID = "([^"]*)";$/m);
  const backend = readClientId("backend/Code.gs", /^ {2}GOOGLE_CLIENT_ID: "([^"]*)",$/m);
  assert.match(page, /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
  assert.equal(backend, page);
});

test("shared.js and backend/Code.gs agree on how many days late is overdue and critical", () => {
  const read = (file, pattern) => {
    const match = fs.readFileSync(path.join(REPO, file), "utf8").match(pattern);
    assert.ok(match, `could not find ${pattern} in ${file}`);
    return Number(match[1]);
  };
  const pageCritical = read("shared.js", /^const CRITICAL_AFTER_DAYS = (\d+);$/m);
  const backendCritical = read("backend/Code.gs", /^ {2}CRITICAL_AFTER_DAYS: (\d+),/m);
  assert.equal(pageCritical, 21);
  assert.equal(backendCritical, pageCritical);
  const pageOverdue = read("shared.js", /^const OVERDUE_AFTER_DAYS = (\d+);$/m);
  const backendOverdue = read("backend/Code.gs", /^ {2}OVERDUE_AFTER_DAYS: (\d+),/m);
  assert.equal(pageOverdue, 7);
  assert.equal(backendOverdue, pageOverdue);
});
