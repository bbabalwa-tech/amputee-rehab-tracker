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

test("app.js and backend/Code.gs agree on how many days late is critical", () => {
  const read = (file, pattern) => {
    const match = fs.readFileSync(path.join(REPO, file), "utf8").match(pattern);
    assert.ok(match, `could not find the critical day count in ${file}`);
    return Number(match[1]);
  };
  const page = read("app.js", /^const CRITICAL_AFTER_DAYS = (\d+);$/m);
  const backend = read("backend/Code.gs", /^ {2}CRITICAL_AFTER_DAYS: (\d+),/m);
  assert.equal(page, 21);
  assert.equal(backend, page);
});
