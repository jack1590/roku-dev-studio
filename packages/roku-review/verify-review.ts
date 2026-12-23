/**
 * Pins the pure parts of a review: diff budgeting, JSON extraction from model replies, and the
 * bucket rules (issue / needs-device / noted / dismissed). Run with `npm run verify -w roku-dev-studio-review`.
 */
import assert from 'node:assert/strict';
import { addedLines, budgetDiff, fileInventory, longFunctions, splitDiff } from './diff';
import { extractJson } from './agent';
import { classify, isPermanentFailure, lensPlan, mergeFindings, runReview } from './review';
import { estimateCents } from './pricing';
import { adfToText, ticketKeyCandidates } from './jira';
import { detectBuild, parseJsonc, projectFolders } from './build-detect';
import { excerptConsole, makeRedactor, testResult, TEST_FILE } from './device';
import { applyDismissals, dismissalPromptBlock, matchDismissal, type Dismissal } from './suppressions';
import type { ReviewFinding } from './review';
import { discussionPromptBlock, toThreads } from './discussion';
import { clipDescription, judgePrompt, reviewerPrompt, type PromptContext } from './prompts';
import { claudeArgs, parseClaudeOutput, toAgentOutput } from './claude-cli';
import { cutAtHeading, isTestPath, nestedRuleFiles, prepareLocalCheckout, readStandards, removeLocalCheckout } from './git';
import { execFileSync } from 'node:child_process';
import { ciFindings, ciInfraFailures, ciPromptBlock, isCodeAnnotation } from './ci';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fileDiff = (path: string, body: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,2 @@\n${body}`;
const diff = [
  fileDiff('components/Player.brs', ' sub init()\n+  m.top.observeField("state", "onState")'),
  fileDiff('package-lock.json', '+  "lockfileVersion": 3'),
  fileDiff('dist/source/main.brs', '+compiled'),
  'diff --git a/images/logo.png b/images/logo.png\nBinary files a/images/logo.png and b/images/logo.png differ',
  fileDiff('source/huge.brs', `+${'x'.repeat(40_000)}`),
].join('\n');

const files = splitDiff(diff);
assert.equal(files.length, 5);
assert.equal(files[0].additions, 1);
assert.equal(files[3].binary, true);

const budgeted = budgetDiff(diff);
const status = Object.fromEntries(budgeted.files.map((f) => [f.path, f.included]));
assert.deepEqual(status, {
  'components/Player.brs': 'full',
  'package-lock.json': 'omitted',
  'dist/source/main.brs': 'omitted',
  'images/logo.png': 'omitted',
  'source/huge.brs': 'truncated',
});
assert.ok(budgeted.text.includes('observeField'));
assert.ok(!budgeted.text.includes('lockfileVersion'));
assert.ok(budgeted.notes.some((n) => n.includes('lock file')));
assert.ok(fileInventory(budgeted).includes('[not in diff: build output]'));
assert.ok(budgetDiff(diff, 100).files.some((f) => f.reason === 'over the size budget'));

assert.deepEqual(extractJson('Here you go:\n```json\n{"findings":[{"title":"a {b}"}]}\n```'), { findings: [{ title: 'a {b}' }] });
assert.deepEqual(extractJson('{"broken": } then {"ok": true}'), { ok: true });
assert.equal(extractJson('no json here'), null);

assert.equal(classify({ verdict: 'dismissed', needsDevice: true, severity: 'critical' }), 'dismissed');
assert.equal(classify({ verdict: 'real', needsDevice: true, severity: 'critical', confidence: 0.9 }), 'needs-device');
assert.equal(classify({ verdict: 'real', needsDevice: false, severity: 'major', confidence: 0.8 }), 'issue');
assert.equal(classify({ verdict: 'real', needsDevice: false, severity: 'info', confidence: 0.95 }), 'noted');
assert.equal(classify({ verdict: 'real', needsDevice: false, severity: 'critical', confidence: 0.3 }), 'noted');
assert.equal(classify({ verdict: 'real', needsDevice: false, severity: 'minor' }), 'issue');

// Retry only what a retry can fix.
assert.ok(isPermanentFailure("You've hit your usage limit You've saved $66 on API model usage"));
assert.ok(!isPermanentFailure('Agent Looping Detected The model got stuck in a repeating response pattern'));
assert.ok(!isPermanentFailure('The reply was not valid JSON.'));

// The same issue from two lenses reaches the judge once, with both lenses and the higher severity.
const merged = mergeFindings({
  correctness: [{ file: 'a.bs', line: 10, title: 'Rejected proxy IP fails with no log', severity: 'minor', detail: 'x' }],
  roku: [
    { file: 'a.bs', line: 12, title: 'Rejected proxy IP fails silently, no log', severity: 'major', detail: 'y' },
    { file: 'a.bs', line: 40, title: 'Observer never removed', severity: 'minor' },
  ],
});
assert.equal(merged.length, 2);
assert.deepEqual(merged[0].raisedBy, ['correctness', 'roku']);
assert.equal(merged[0].severity, 'major');

// Ticket keys: description, then title, then branch (case-insensitive there); no duplicates.
assert.deepEqual(ticketKeyCandidates([
  { from: 'PR description', text: 'Implements ROK-8326. See also ROK-8326 and UTF-8 notes.' },
  { from: 'PR title', text: 'ROK-9028: carousel' },
  { from: 'branch name', text: 'agutierrezf/fix/rok-8326-qa-deeplink' },
]).map((c) => `${c.key}@${c.from}`), ['ROK-8326@PR description', 'UTF-8@PR description', 'ROK-9028@PR title']);
// ADF (JIRA rich text) to plain text: paragraphs, list items, links.
assert.equal(adfToText({ type: 'doc', content: [
  { type: 'paragraph', content: [{ type: 'text', text: 'Given a QA deep link' }] },
  { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'set the proxy', marks: [{ type: 'link', attrs: { href: 'https://figma.com/x' } }] }] }] }] },
] }).trim(), 'Given a QA deep link\n\n- set the proxy (https://figma.com/x)');

// Price estimate, list price per 1M: the version-specific rows must win over the family rows; unknown models give null.
for (const [model, cents] of [
  ['claude-opus-5-6', 620], ['claude-opus-5-5', 620], ['claude-opus-5', 800], ['claude-opus-4-8', 800],
  ['claude-sonnet-5-6', 310], ['claude-sonnet-5', 320], ['claude-sonnet-4-6', 480],
  ['claude-haiku-5-5', 16], ['claude-haiku-4-5', 160],
] as const) {
  assert.equal(Math.round(estimateCents(model, { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0 })!), cents, model);
}
assert.equal(estimateCents('composer-9', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }), null);

async function buildChecks(): Promise<void> {
  assert.deepEqual(parseJsonc('{ // c\n "a": "http://x", /* b */ "b": [1,], }'), { a: 'http://x', b: [1] });
  const fixture: Record<string, string> = {
    '.vscode/launch.json': '{ "configurations": [ { "type": "brightscript", "rootDir": "${workspaceFolder}/dist", // comment\n "preLaunchTask": "npm:generate-code", }, ], }',
    '.vscode/tasks.json': '{ "tasks": [ { "type": "npm", "script": "generate-code", "label": "npm:generate-code" } ] }',
    'package.json': '{ "scripts": { "build": "x" } }',
    'package-lock.json': '{}',
  };
  const read = async (p: string) => fixture[p] ?? null;
  assert.deepEqual(await detectBuild(read), { command: 'npm run generate-code', outDir: 'dist', install: 'npm ci', detectedFrom: '.vscode/launch.json (preLaunchTask "npm:generate-code")' });
  assert.deepEqual(await detectBuild(async (p) => ({ 'package.json': '{"scripts":{"build":"bsc"}}', 'bsconfig.json': '{"stagingDir":"out/stage"}' } as Record<string, string>)[p] ?? null), { command: 'npm run build', outDir: 'out/stage', install: 'npm install', detectedFrom: 'package.json script "build"' });
  assert.deepEqual(await detectBuild(async (p) => (p === 'manifest' ? 'title=x' : null)), { command: '', outDir: '.', install: '', detectedFrom: 'manifest at the repo root (no build step)' });
  assert.equal(await detectBuild(async () => null), null);
  // Test build: script + bsconfig.test.json staging, or a staging folder named in the script file.
  const withTests: Record<string, string> = { 'package.json': '{"scripts":{"build":"bsc","test:build":"ts-node scripts/tests/build-tests.ts"}}', 'bsconfig.test.json': '{"stagingDir":"out/tests-staging"}' };
  assert.deepEqual(await detectBuild(async (p) => withTests[p] ?? null).then((d) => d && { t: d.testCommand, o: d.testOutDir }), { t: 'npm run test:build', o: 'out/tests-staging' });
  const viaScript: Record<string, string> = { 'package.json': '{"scripts":{"build":"bsc","test:build":"ts-node scripts/tests/build-tests.ts"}}', 'scripts/tests/build-tests.ts': 'const STAGING_DIR = "out/tests-staging";' };
  assert.equal((await detectBuild(async (p) => viaScript[p] ?? null))?.testOutDir, 'out/tests-staging');
  assert.equal((await detectBuild(async (p) => ({ 'package.json': '{"scripts":{"build":"bsc","test":"exit 0"}}' } as Record<string, string>)[p] ?? null))?.testCommand, undefined);
  // Several test builds (like a ref app): main test bsconfig first, launch configs too, deploy scripts never.
  const refapp: Record<string, string> = {
    'package.json': JSON.stringify({ scripts: {
      build: 'gulp build',
      'build:refactor-tests': 'npx bsc --project bsconfig.refactor.json',
      'build-all-tests': 'npx bsc --project bsconfig.test.json',
      'test:deploy': 'npx bsc --project bsconfig.test.json --create-package true && roku-deploy',
    } }),
    'bsconfig.test.json': '{"stagingDir":"out/staging-test"}',
    '.vscode/launch.json': '{"configurations":[{"name":"Build","type":"brightscript","rootDir":"${workspaceFolder}/build","preLaunchTask":"build"},{"name":"Run Ref App Tests","type":"brightscript","rootDir":"${workspaceFolder}/out/staging-ref-app-tests","preLaunchTask":"build:ref-app-tests"}]}',
    '.vscode/tasks.json': '{"tasks":[{"label":"build","type":"npm","script":"build"},{"label":"build:ref-app-tests","type":"shell","command":"npm run build:ref-app-tests"}]}',
  };
  const opts = (await detectBuild(async (p) => refapp[p] ?? null))?.testOptions ?? [];
  assert.deepEqual(opts.map((o) => [o.command, o.outDir]), [
    ['npm run build-all-tests', 'out/staging-test'],
    ['npm run build:refactor-tests', ''],
    ['npm run build:ref-app-tests', 'out/staging-ref-app-tests'],
  ]);
  // Project folders: roots that hold a Roku project, shallow first, never build output or deps.
  assert.deepEqual(projectFolders(['manifest', 'sample-app/manifest', 'sample-app/package.json', 'node_modules/x/package.json', 'out/manifest', 'a/b/c/d/manifest']), ['', 'sample-app']);
}

async function deviceChecks(): Promise<void> {
  // Test files by name, any layout; helpers are not test files.
  assert.ok(TEST_FILE.test('tests/specs/ProxyManager.deeplink.spec.bs') && TEST_FILE.test('source/foo.test.brs'));
  assert.ok(!TEST_FILE.test('tests/helpers/mocks.bs') && !TEST_FILE.test('src/specialty.bs') && !TEST_FILE.test('bsconfig.test.json'));
  // Result lines of common frameworks; nothing invented when none was printed.
  assert.equal(testResult('...\n[Rooibos Result]: PASS\n'), 'PASS');
  assert.equal(testResult('[Rooibos Result]: FAIL'), 'FAIL');
  assert.equal(testResult('  RESULT: Fail'), 'FAIL');
  assert.equal(testResult('booting… no result'), undefined);

  // CI: annotated red checks are facts; unannotated red ones are infrastructure, not evidence.
  const ci = {
    headSha: 'a'.repeat(40),
    checks: [
      { name: 'bslint', state: 'failure' as const, annotations: [{ path: 'src/a.bs', line: 3, level: 'failure' as const, message: 'Unused variable' }] },
      { name: 'device-tests', state: 'failure' as const, annotations: [] },
      { name: 'build', state: 'success' as const, annotations: [] },
    ],
  };
  assert.equal(ciFindings(ci).length, 1);
  assert.ok(!isCodeAnnotation('.github', 'Process completed with exit code 1.') && isCodeAnnotation('src/a.bs', 'Unused variable'));
  assert.deepEqual(ciInfraFailures(ci).map((c) => c.name), ['device-tests']);
  assert.ok(ciPromptBlock(ci).includes('likely infrastructure') && ciPromptBlock(ci).includes('build: success'));

  const consoleText = ['boot', '\u001b[32m[RDS-PROBE] price=9.99\u001b[0m', 'noise', 'BRIGHTSCRIPT: ERROR: roSGNode.AddReplace: "price": Type mismatch', ...Array.from({ length: 100 }, (_, i) => `line ${i}`)].join('\n');
  const excerpt = excerptConsole(consoleText);
  assert.ok(excerpt.startsWith('[RDS-PROBE] price=9.99'), 'probe lines first, ANSI stripped');
  assert.ok(excerpt.includes('BRIGHTSCRIPT: ERROR'));
  assert.ok(excerpt.includes('line 99') && !excerpt.includes('line 5\n'));

  const redact = makeRedactor(['hunter2secret', 'short', 'ghp_abcdefghij']);
  assert.equal(redact('pw=hunter2secret token ghp_abcdefghij short'), 'pw=••• token ••• short');
  // Unknown secrets: header values named like keys/tokens, and JWTs.
  assert.equal(redact("-H 'x-acme-api-key: Fake0Key0Value' -H 'x-acme-platform: roku'"), "-H 'x-acme-api-key: •••' -H 'x-acme-platform: roku'");
  assert.equal(redact('jwt eyJhbGciOiJSUzI1.eyJpc3MiOiJ1cm4.sig_part-1 ok'), 'jwt ••• ok');
  assert.equal(redact('Authorization: Bearer abcdef123456'), 'Authorization: Bearer •••');

  // A flood of long lines must not push probe lines out of the excerpt.
  const flood = ['[RDS-PROBE] gate=1', ...Array.from({ length: 200 }, () => `curl ${'x'.repeat(2000)}`)].join('\n');
  const floodExcerpt = excerptConsole(flood);
  assert.ok(floodExcerpt.startsWith('[RDS-PROBE] gate=1') && floodExcerpt.length <= 10_000);
}

// Remembered dismissals: same file after one; anywhere in the repo after two; never CI facts.
{
  const d = (file: string, title: string, at = 1): Dismissal => ({ id: `${file}${at}`, file, title, at });
  const once = [d('a.brs', 'Magic number used for row height')];
  assert.ok(matchDismissal({ file: 'a.brs', title: 'Magic number for row height' }, once), 'reworded title on the same file');
  assert.equal(matchDismissal({ file: 'b.brs', title: 'Magic number used for row height' }, once), undefined, 'one dismissal stays on its file');
  const twice = [...once, d('c.brs', 'Magic number used for the row height', 2)];
  assert.ok(matchDismissal({ file: 'b.brs', title: 'Magic number used for row height' }, twice), 'two dismissals go repo-wide');
  assert.equal(matchDismissal({ file: 'a.brs', title: 'Unobserved field leaks the timer' }, twice), undefined, 'a different objection');
  const f = (id: string, extra: Partial<ReviewFinding> = {}): ReviewFinding => ({ id, title: 'Magic number used for row height', detail: '', severity: 'minor', file: 'b.brs', status: 'issue', reasoning: '', sources: [], inDiff: true, ...extra });
  const findings = [f('x'), f('ci', { ci: { check: 'lint' } })];
  assert.equal(applyDismissals(findings, twice), 1);
  assert.equal(findings[0].status, 'dismissed');
  assert.equal(findings[0].userDismissed?.previousStatus, 'issue');
  assert.equal(findings[1].status, 'issue', 'CI findings are facts');
  assert.equal(dismissalPromptBlock([]), '');
  assert.ok(dismissalPromptBlock(twice).indexOf('the row height') < dismissalPromptBlock(twice).indexOf('used for row height'), 'most recent first');
}

// PR discussion: threads fold replies, drop bots and our marker, open threads first.
{
  const c = (id: number, login: string, body: string, at: string, bot = false) => ({ databaseId: id, url: `u${id}`, body, createdAt: at, author: { login, __typename: bot ? 'Bot' : 'User' } });
  const threads = toThreads({
    reviewThreads: { nodes: [
      { isResolved: true, isOutdated: false, path: 'a.brs', line: 3, originalLine: 3, comments: { nodes: [c(1, 'me', 'old', '2026-10-01')] } },
      { isResolved: false, isOutdated: false, path: 'b.brs', line: null, originalLine: 9, comments: { nodes: [c(2, 'me', 'Fix this\n\n<!-- rds-review:abc -->', '2026-10-02'), c(3, 'author', 'Keeping it: reason', '2026-10-03')] } },
    ] },
    comments: { nodes: [c(4, 'github-actions', 'Coverage', '2026-10-04', true), c(5, 'me', 'Overall note', '2026-10-05')] },
  });
  assert.deepEqual(threads.map((t) => t.id), ['c5', 't2', 't1'], 'open first, newest first; bots dropped');
  const t2 = threads.find((t) => t.id === 't2')!;
  assert.equal(t2.rootId, 2);
  assert.equal(t2.line, 9, 'falls back to originalLine');
  assert.equal(t2.comments[0].body, 'Fix this', 'our hidden marker is stripped');
  assert.equal(t2.comments[1].author, 'author');
  assert.ok(discussionPromptBlock({ threads }).includes('"id": "t2"'));
  assert.equal(t2.markerId, 'abc', 'our finding id is read from the marker');
  assert.ok(discussionPromptBlock({ threads }).includes('"ourFinding": "abc"'));
  assert.ok(discussionPromptBlock({ threads: [], error: 'HTTP 403' }).includes('could not be read'));
}

// Long PR descriptions keep their start and their end (where "settled in earlier rounds" sections live).
{
  assert.equal(clipDescription('short'), 'short');
  const long = `START${'x'.repeat(20_000)}## Settled in earlier review rounds\nanswer`;
  const clipped = clipDescription(long);
  assert.ok(clipped.startsWith('START') && clipped.endsWith('## Settled in earlier review rounds\nanswer'));
  assert.ok(clipped.length < 16_200 && clipped.includes('characters of the description cut here'));
}

/** Local branch checkout: committed work only, base from origin/HEAD, incremental diff, clear errors. */
async function localCheckoutChecks(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'rds-local-'));
  const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd: string, file: string, text: string) => {
    writeFileSync(join(cwd, file), text);
    g(cwd, 'add', file);
    g(cwd, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', file);
  };
  try {
    const origin = join(root, 'origin.git');
    g(root, 'init', '-q', '--bare', '-b', 'main', origin);
    const work = join(root, 'work');
    g(root, 'clone', '-q', origin, work);
    g(work, 'checkout', '-q', '-b', 'main');
    commit(work, 'a.brs', 'sub a()\nend sub\n');
    g(work, 'push', '-q', 'origin', 'main');
    g(work, 'remote', 'set-head', 'origin', 'main');
    g(work, 'checkout', '-q', '-b', 'feat/x');
    commit(work, 'b.brs', 'sub b()\nend sub\n');
    writeFileSync(join(work, 'b.brs'), 'UNCOMMITTED\n');
    const dataDir = join(root, 'data');

    const co = await prepareLocalCheckout({ path: work, dataDir });
    assert.equal(co.branch, 'feat/x');
    assert.equal(co.baseRef, 'main');
    assert.match(co.diff, /b\.brs/);
    assert.doesNotMatch(co.diff, /a\.brs/);
    assert.doesNotMatch(co.diff, /UNCOMMITTED/, 'uncommitted edits are not reviewed');
    assert.equal(readFileSync(join(co.worktree, 'b.brs'), 'utf-8').includes('UNCOMMITTED'), false);
    assert.equal(g(work, 'worktree', 'list').split('\n').length, 1, 'the user repo gets no worktree');

    g(work, 'checkout', '-q', '--', 'b.brs');
    commit(work, 'c.brs', 'sub second()\nend sub\n');
    const co2 = await prepareLocalCheckout({ path: work, dataDir, sinceSha: co.headSha });
    assert.ok(co2.sinceDiff !== undefined && /c\.brs/.test(co2.sinceDiff) && !/b\.brs/.test(co2.sinceDiff));
    assert.equal((await prepareLocalCheckout({ path: work, base: 'main', dataDir })).baseRef, 'main');
    await removeLocalCheckout(co2.worktree);
    assert.equal(existsSync(co2.worktree), false);

    // The true base: fetched into the review copy, whatever state the user's own refs are in.
    const up = join(root, 'stale');
    const upstream = join(root, 'upstream.git');
    g(root, 'init', '-q', '--bare', '-b', 'main', upstream);
    g(root, 'clone', '-q', upstream, up);
    g(up, 'checkout', '-q', '-b', 'develop');
    commit(up, 'base1.brs', '1\n');
    g(up, 'push', '-q', 'origin', 'develop');
    const staleRef = g(up, 'rev-parse', 'refs/remotes/origin/develop');
    const fresher = join(root, 'fresher');
    g(root, 'clone', '-q', '-b', 'develop', upstream, fresher);
    commit(fresher, 'moved.brs', 'moved on\n');
    g(fresher, 'push', '-q', 'origin', 'develop');
    // The user's branch merged the newer base, while their origin/develop never moved.
    g(up, 'remote', 'add', 'live', upstream);
    g(up, 'fetch', '-q', 'live');
    assert.equal(g(up, 'rev-parse', 'refs/remotes/origin/develop'), staleRef);
    g(up, 'checkout', '-q', '-b', 'feat/y', 'live/develop');
    commit(up, 'mine.brs', 'mine\n');
    g(up, 'branch', 'origin/develop', staleRef); // a stray local branch named like a remote ref
    const refsBefore = g(up, 'for-each-ref');
    const remote = { url: upstream, owns: (u: string) => u === upstream };

    const fresh = await prepareLocalCheckout({ path: up, base: 'develop', dataDir, remote });
    assert.equal(fresh.baseRef, 'develop');
    assert.match(fresh.diff, /mine\.brs/);
    assert.doesNotMatch(fresh.diff, /moved\.brs/, 'a stale origin ref must not widen the diff');
    assert.deepEqual(fresh.baseNotes, []);
    assert.equal(g(up, 'for-each-ref'), refsBefore, "the user's refs are untouched");

    const noFetch = await prepareLocalCheckout({ path: up, base: 'develop', dataDir });
    assert.match(noFetch.diff, /moved\.brs/, 'without a remote the local ref is all there is');
    assert.match(noFetch.baseNotes.join(), /could not be refreshed.*may be stale/);

    const failed = await prepareLocalCheckout({ path: up, base: 'develop', dataDir, remote: { url: join(root, 'missing.git'), owns: () => false } });
    assert.match(failed.baseNotes.join(), /could not be refreshed.*may be stale/);

    for (const named of ['origin/develop', 'live/develop']) {
      const co3 = await prepareLocalCheckout({ path: up, base: named, dataDir, remote });
      assert.equal(co3.baseRef, 'develop', `${named} names the branch on a remote`);
      assert.doesNotMatch(co3.diff, /moved\.brs/);
    }
    assert.doesNotMatch((await prepareLocalCheckout({ path: up, base: 'live/develop', dataDir })).diff, /moved\.brs/, 'a named remote ref is used as is');
    assert.match((await prepareLocalCheckout({ path: up, base: 'origin/develop', dataDir })).diff, /moved\.brs/);
    assert.equal(
      (await prepareLocalCheckout({ path: up, base: 'origin/develop', dataDir })).diff,
      g(up, 'diff', '--no-color', '--find-renames', g(up, 'merge-base', 'refs/remotes/origin/develop', 'HEAD'), 'HEAD') + '\n',
      'origin/develop is the remote ref, not the stray local branch'
    );
    await assert.rejects(prepareLocalCheckout({ path: up, base: 'nowhere', dataDir, remote }), /"nowhere" not found/);
    assert.equal((await prepareLocalCheckout({ path: up, base: 'develop', dataDir, remote })).baseStale, false);
    assert.equal(noFetch.baseStale, true, 'a base that could not be refreshed is marked, not only described');

    // A remote of another repo: its develop is not this repo's, so it is neither fetched nor renamed.
    const forkUp = join(root, 'canonical.git');
    g(root, 'init', '-q', '--bare', '-b', 'develop', forkUp);
    g(up, 'push', '-q', forkUp, 'refs/remotes/live/develop:refs/heads/develop');
    const canon = join(root, 'canonical');
    g(root, 'clone', '-q', '-b', 'develop', forkUp, canon);
    commit(canon, 'canon-only.brs', 'canon\n');
    g(canon, 'push', '-q', 'origin', 'develop');
    g(up, 'remote', 'add', 'other', forkUp);
    g(up, 'fetch', '-q', 'other');
    const onOther = await prepareLocalCheckout({ path: up, base: 'other/develop', dataDir, remote });
    assert.equal(onOther.baseRef, 'other/develop', 'kept apart from this repo\'s develop');
    assert.match(onOther.baseNotes.join(), /may be stale/);
    assert.equal(onOther.baseStale, false, 'the exact ref the user named: a re-review may build on it');
    assert.doesNotMatch(onOther.diff, /moved\.brs/, 'the ref the user named, not develop from another repo');

    // A branch whose first segment equals a remote's name is a branch, not that remote's ref.
    g(up, 'push', '-q', upstream, 'refs/remotes/live/develop:refs/heads/other/wip');
    const onSlash = await prepareLocalCheckout({ path: up, base: 'other/wip', dataDir, remote });
    assert.equal(onSlash.baseRef, 'other/wip');
    assert.deepEqual(onSlash.baseNotes, []);
    assert.doesNotMatch(onSlash.diff, /moved\.brs/);

    // A PR's base is always a plain branch name, even when it looks like a remote's ref.
    g(up, 'push', '-q', upstream, 'refs/remotes/live/develop:refs/heads/live/develop-old');
    g(up, 'fetch', '-q', 'live');
    const prBased = await prepareLocalCheckout({ path: up, prBase: 'live/develop-old', dataDir, remote });
    assert.equal(prBased.baseRef, 'live/develop-old');
    assert.deepEqual(prBased.baseNotes, []);
    assert.equal((await prepareLocalCheckout({ path: up, prBase: 'develop', base: 'stack-parent-missing', dataDir, remote }).catch((e: Error) => e.message)), 'Base branch "stack-parent-missing" not found locally or on origin.', 'an explicit base wins over the PR');
    g(up, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    assert.equal((await prepareLocalCheckout({ path: up, prBase: 'release/1.0+hf', dataDir, remote })).baseRef, 'develop', 'a PR base git refs here cannot name falls back to the default');
    g(up, 'branch', 'stack-parent', 'live/develop');
    const onStack = await prepareLocalCheckout({ path: up, base: 'stack-parent', dataDir, remote });
    assert.equal(onStack.baseRef, 'stack-parent', 'a branch only on this machine still works as a base');
    assert.equal(onStack.baseStale, false, 'there is no fresher copy of a local branch');
    assert.doesNotMatch(onStack.baseNotes.join(), /may be stale/);
    assert.match(onStack.baseNotes.join(), /local branch refs\/heads\/stack-parent/);
    assert.doesNotMatch(onStack.diff, /moved\.brs/);
    g(up, 'checkout', '-q', 'stack-parent');
    await assert.rejects(prepareLocalCheckout({ path: up, base: 'live/develop', dataDir, remote }), /Nothing to review/);
    assert.equal(readdirSync(join(dataDir, 'local')).some((n) => n.includes('stack-parent')), false, 'a refused review leaves no copy behind');

    const notRepo = join(root, 'plain');
    mkdirSync(notRepo);
    await assert.rejects(prepareLocalCheckout({ path: notRepo, dataDir }), /not a git checkout/);
    await assert.rejects(prepareLocalCheckout({ path: work, base: 'nope', dataDir }), /"nope" not found/);
    g(work, 'checkout', '-q', '--detach');
    await assert.rejects(prepareLocalCheckout({ path: work, dataDir }), /Check out a branch first/);
    g(work, 'checkout', '-q', 'main');
    await assert.rejects(prepareLocalCheckout({ path: work, dataDir }), /Nothing to review/);
    g(work, 'checkout', '-q', 'feat/x');
    g(work, 'remote', 'set-head', 'origin', '-d');
    await assert.rejects(prepareLocalCheckout({ path: work, dataDir }), /Pass base/);
    g(work, 'remote', 'remove', 'origin');
    await assert.rejects(prepareLocalCheckout({ path: work, base: 'main', dataDir }), /no origin remote/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Claude Code engine: read-only flags, result parsing past CLI notices, usage mapping, failures.
{
  const args = claudeArgs('claude-sonnet-5-5');
  assert.deepEqual(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2), ['--tools', 'Read,Grep,Glob'], 'read-only tools only');
  assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
  assert.equal(args[args.indexOf('--setting-sources') + 1], '', 'no user/project/local settings (hooks, plugins)');
  const out = '[claude-code:unrecognized_model] {"model":"claude-sonnet-5-5"}\n{"type":"result","is_error":false,"result":"{\\"findings\\":[]}","num_turns":4,"total_cost_usd":0.5,"usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":300,"cache_creation_input_tokens":70}}';
  const parsed = parseClaudeOutput(out);
  assert.ok(parsed && parsed.type === 'result', 'skips the notice line');
  const run = toAgentOutput('claude-sonnet-5-5', parsed, 1000, '');
  assert.equal(run.status, 'finished');
  assert.equal(run.text, '{"findings":[]}');
  assert.equal(run.toolCalls, 3);
  assert.equal(run.usage?.total, 400);
  assert.equal(run.usage?.rawCents, 50);
  assert.equal(run.usage?.chargedCents, 0, 'a Claude plan is not billed per run');
  const failed = toAgentOutput('claude-opus-5-5', { type: 'result', is_error: true, result: 'API Error: 400 Claude Code 2.1.267 does not support this model; version 2.1.280 or newer is required' }, 10, '');
  assert.equal(failed.status, 'error');
  assert.ok(isPermanentFailure(failed.error ?? ''), 'unsupported model is not retried');
  assert.ok(isPermanentFailure("You've hit your usage limit"), 'plan limit is not retried');
  assert.equal(toAgentOutput('m', null, 1, 'boom\nnot logged in').status, 'error');
}

// A judge that cannot run at all (old CLI, quota, auth) fails the review instead of passing it off
// as done with every finding unverified. Drives runReview through a fake `claude` binary.
async function judgeFailureChecks(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'rds-judge-'));
  try {
    const bin = join(root, 'claude');
    const result = (o: object) => JSON.stringify({ type: 'result', num_turns: 1, ...o });
    writeFileSync(
      bin,
      `#!/bin/sh\ncat >/dev/null\ncase "$*" in\n  *judge-model*) echo '${result({ is_error: true, result: 'API Error: 400 Claude Code 2.1.267 does not support this model; version 2.1.280 or newer is required.' })}' ;;\n  *) echo '${result({ is_error: false, result: '{"findings":[{"title":"t","file":"a.brs","line":1,"severity":"major"}]}' })}' ;;\nesac\n`,
      { mode: 0o755 },
    );
    const run = (judgeError?: string) =>
      runReview({
        apiKey: '',
        backend: { engine: 'claude', claude: { bin, env: process.env } },
        models: { reviewer1: 'rev-model', judge: judgeError ?? 'judge-model' },
        ctx: { repo: 'o/r', prNumber: 1, title: '', body: '', author: '', baseRef: 'main', headRef: 'f', inventory: '', diffNotes: [], diff: '', standards: [], wikiBlock: '', instructions: '' },
        worktree: root,
        headSha: 'abc',
        changedFiles: ['a.brs'],
        wikiPages: [],
      });
    await assert.rejects(run(), /judge cannot run.*does not support this model/i, 'a permanent judge failure fails the review');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Lens plan: tests-only swaps security for test strength; mixed adds it as a fourth lens.
const models = { reviewer1: 'a', reviewer2: 'b', reviewer3: 'c' };
assert.deepEqual(lensPlan(['source/a.brs'], models).map(([l]) => l), ['correctness', 'security', 'roku']);
assert.deepEqual(lensPlan(['tests/a.spec.bs', 'tests/helpers/h.bs'], models).map(([l, m]) => `${l}:${m}`), ['correctness:a', 'tests:b', 'roku:c']);
assert.deepEqual(lensPlan(['source/a.brs', 'source/a.spec.bs'], { reviewer1: 'a' }).map(([l, m]) => `${l}:${m}`), ['correctness:a', 'security:undefined', 'roku:undefined', 'tests:a']);
assert.ok(isTestPath('tests/helpers/Fake.bs') && isTestPath('components/X.spec.bs') && !isTestPath('source/testing.brs'));

// Nested rule files: nearest above each changed file, root left out, most-covering first.
const present = new Set(['tests/AGENTS.md', 'tests/unit/CLAUDE.md', 'AGENTS.md']);
assert.deepEqual(nestedRuleFiles(['tests/unit/a.bs', 'tests/unit/b.bs', 'tests/c.bs', 'source/x.brs'], (p) => present.has(p)), ['tests/AGENTS.md', 'tests/unit/CLAUDE.md']);
assert.equal(cutAtHeading('short', 10), 'short');
const doc = `# A\n${'a'.repeat(50)}\n## B\n${'b'.repeat(50)}`;
assert.ok(cutAtHeading(doc, 80).startsWith(`# A\n${'a'.repeat(50)}\n…`));

// Hunks to new-file lines, and long functions that contain a changed line.
const added = addedLines('diff --git a/s.brs b/s.brs\n--- a/s.brs\n+++ b/s.brs\n@@ -1,2 +1,3 @@\n line1\n-old\n+new2\n+new3\n@@ -10 +11 @@\n+new11');
assert.deepEqual([...added.get('s.brs')!], [2, 3, 11]);
const brs = ['sub short()', 'end sub', 'function big(x) as integer', ...Array.from({ length: 52 }, (_, i) => (i === 5 ? '  cb = function() : return 1 : end function' : `  x = x + ${i}`)), 'end function'].join('\n');
assert.deepEqual(longFunctions(brs, new Set([10])), [{ name: 'big', start: 3, end: 56, lines: 54 }]);
assert.deepEqual(longFunctions(brs, new Set([1])), []);
// One-word endfunction closes; interface signatures open nothing.
const brs2 = ['interface I', '  function sig() as string', 'end interface', brs.replace(/\nend function$/, '\nendfunction'), 'sub after()', 'end sub'].join('\n');
assert.deepEqual(longFunctions(brs2, new Set([13])), [{ name: 'big', start: 6, end: 59, lines: 54 }]);

// Prompts: the test lens, script checks only for script files, previous findings, judge rules.
const pctx: PromptContext = { repo: 'o/r', prNumber: 1, title: 't', body: 'b', author: 'a', baseRef: 'main', headRef: 'h', inventory: '- source/a.brs', diffNotes: [], diff: '', standards: [{ path: 'tests/AGENTS.md', text: 'rule' }], wikiBlock: '', instructions: '', commits: '- fix: thing' };
const prev = [{ id: 'abc', title: 'Leak', detail: '', severity: 'minor', file: 'x.brs', line: 3 }];
assert.ok(reviewerPrompt(pctx, 'tests').includes('TEST STRENGTH and ISOLATION'));
assert.ok(!reviewerPrompt(pctx, 'correctness').includes('touches scripts or CI'));
assert.ok(reviewerPrompt({ ...pctx, inventory: '- scripts/run.sh' }, 'security').includes('touches scripts or CI'));
assert.ok(!reviewerPrompt({ ...pctx, inventory: '- scripts/run.sh' }, 'roku').includes('touches scripts or CI'));
assert.ok(reviewerPrompt(pctx, 'roku', prev).includes('- abc: Leak (x.brs:3)'));
assert.ok(reviewerPrompt(pctx, 'roku').includes('Commit messages:\n- fix: thing'));
assert.ok(reviewerPrompt(pctx, 'roku').includes('### tests/AGENTS.md (applies to files under tests/)'));
assert.ok(judgePrompt(pctx, []).includes('A code comment is intent, not proof'));

/** readStandards: nested rule file and the doc it links to, heading cuts, no duplicate CLAUDE.md. */
async function standardsChecks(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'rds-std-'));
  try {
    mkdirSync(join(root, 'tests'), { recursive: true });
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'AGENTS.md'), `# Root\n${'r'.repeat(7000)}\n## Never log tokens\nnever`);
    writeFileSync(join(root, 'CLAUDE.md'), `# Root\n${'r'.repeat(7000)}\n## Never log tokens\nnever`);
    writeFileSync(join(root, 'tests', 'AGENTS.md'), 'Use [legacy]. See [guide](../docs/GUIDE.md) and [web](https://x.test/a.md).');
    writeFileSync(join(root, 'docs', 'GUIDE.md'), 'guide text');
    const got = await readStandards(root, ['tests/a.spec.bs']);
    assert.deepEqual(got.map((f) => f.path), ['AGENTS.md', 'tests/AGENTS.md', 'docs/GUIDE.md']);
    assert.ok(got[0].text.includes('Never log tokens'), 'a rule file is not cut at 6000 chars');
    // A long CLAUDE.md that repeats AGENTS.md is still caught after AGENTS.md is cut, and root rules leave room.
    const long = `# Root\n${'r'.repeat(13000)}\n## Tail\nend`;
    writeFileSync(join(root, 'AGENTS.md'), long);
    writeFileSync(join(root, 'CLAUDE.md'), long);
    writeFileSync(join(root, 'bsconfig.json'), '{}');
    assert.deepEqual((await readStandards(root, ['tests/a.spec.bs'])).map((f) => f.path), ['AGENTS.md', 'tests/AGENTS.md', 'docs/GUIDE.md', 'bsconfig.json']);
    assert.deepEqual((await readStandards(root)).map((f) => f.path), ['AGENTS.md', 'bsconfig.json']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void buildChecks().then(deviceChecks).then(localCheckoutChecks).then(judgeFailureChecks).then(standardsChecks).then(() => console.log('verify-review: ok'));
