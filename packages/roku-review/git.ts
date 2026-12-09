/**
 * Checks out a PR for review: one shared blobless clone per repo, one worktree per PR.
 *
 * The GitHub token reaches git only through environment config for the duration of each command
 * (GIT_CONFIG_COUNT/KEY/VALUE), so it is never written to `.git/config`, never part of a URL, and
 * never on the command line. Git runs without a shell, and every ref and path is validated first.
 */

import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs, existsSync } from 'fs';
import * as path from 'path';
import { addedLines, longFunctions } from './diff';

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_PATTERN = /^[A-Za-z0-9._/-]+$/;

export interface Checkout {
  worktree: string;
  headSha: string;
  baseRef: string;
  /** `git diff merge-base..head`, i.e. exactly what the PR changes. */
  diff: string;
  /** Only the commits since the previous review, when that head is still in the PR's history. */
  sinceDiff?: string;
  /** Subjects and bodies of the non-merge commits merge-base..head, cut to COMMITS_MAX. */
  commits: string;
}

const COMMITS_MAX = 4000;
const commitLog = (out: string) => (out.length > COMMITS_MAX ? `${out.slice(0, COMMITS_MAX)}\n… (older commits cut)` : out).trim();

/** Folder in the worktree for review files agents may read (the full PR diff). Never built or committed. */
export const REVIEW_DIR = '.rds-review';

/** Serialises git work per repo: clones and worktrees share one object store. */
const repoLocks = new Map<string, Promise<unknown>>();
function withRepoLock<T>(repo: string, work: () => Promise<T>): Promise<T> {
  const previous = repoLocks.get(repo) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  repoLocks.set(repo, next);
  return next;
}

function git(args: string[], opts: { cwd?: string; token?: string; signal?: AbortSignal }): Promise<string> {
  // No token (a local checkout): plain git, no auth header.
  const env = opts.token
    ? {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${opts.token}`).toString('base64')}`,
      }
    : { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: opts.cwd, env, signal: opts.signal, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        // Never echo the env; stderr from git does not contain the header.
        const message = String(stderr || err.message).trim().split('\n').slice(-3).join(' ');
        reject(new Error(`git ${args[0]} failed: ${message}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

function slug(repo: string): string {
  return repo.replace('/', '__');
}

export async function prepareCheckout(input: {
  repo: string;
  prNumber: number;
  baseRef: string;
  token: string;
  dataDir: string;
  signal?: AbortSignal;
  /** Head of the previous review: when it is still in the PR's history, also return the diff of only the new commits. */
  sinceSha?: string;
}): Promise<Checkout> {
  const { repo, prNumber, baseRef, token, dataDir, signal, sinceSha } = input;
  if (!REPO_PATTERN.test(repo)) throw new Error('Invalid repo name.');
  if (!Number.isInteger(prNumber) || prNumber <= 0) throw new Error('Invalid PR number.');
  if (!REF_PATTERN.test(baseRef) || baseRef.startsWith('-') || baseRef.includes('..')) throw new Error('Invalid base branch name.');

  const repoDir = path.join(dataDir, 'repos', slug(repo));
  const worktree = path.join(dataDir, 'worktrees', `${slug(repo)}__pr${prNumber}`);
  const prRef = `refs/rds/pr-${prNumber}`;
  const baseLocal = `refs/rds/base/${baseRef}`;

  return withRepoLock(repo, async () => {
    await fs.mkdir(path.dirname(repoDir), { recursive: true });
    await fs.mkdir(path.dirname(worktree), { recursive: true });
    if (!existsSync(path.join(repoDir, '.git'))) {
      await fs.rm(repoDir, { recursive: true, force: true });
      await git(['clone', '--filter=blob:none', '--no-checkout', `https://github.com/${repo}.git`, repoDir], { token, signal });
    }
    await git(['fetch', '--force', '--no-tags', 'origin', `+refs/pull/${prNumber}/head:${prRef}`, `+refs/heads/${baseRef}:${baseLocal}`], { cwd: repoDir, token, signal });

    // A fresh worktree every time: an earlier review may have left probe prints in it.
    if (existsSync(worktree)) {
      await git(['worktree', 'remove', '--force', worktree], { cwd: repoDir, token, signal }).catch(() => undefined);
      await fs.rm(worktree, { recursive: true, force: true });
    }
    await git(['worktree', 'prune'], { cwd: repoDir, token, signal });
    await git(['worktree', 'add', '--detach', worktree, prRef], { cwd: repoDir, token, signal });

    const headSha = (await git(['rev-parse', prRef], { cwd: repoDir, token, signal })).trim();
    const mergeBase = (await git(['merge-base', baseLocal, prRef], { cwd: repoDir, token, signal })).trim();
    const diff = await git(['diff', '--no-color', '--find-renames', mergeBase, prRef], { cwd: repoDir, token, signal });
    const commits = commitLog(await git(['log', '--no-merges', '--format=- %s%n%b', `${mergeBase}..${prRef}`], { cwd: repoDir, token, signal }).catch(() => ''));
    // The whole PR diff stays on disk for agents to read, whatever the prompt shows.
    await fs.mkdir(path.join(worktree, REVIEW_DIR), { recursive: true });
    await fs.writeFile(path.join(worktree, REVIEW_DIR, 'pr.diff'), diff, 'utf-8');

    let sinceDiff: string | undefined;
    if (sinceSha && /^[0-9a-f]{40}$/.test(sinceSha) && sinceSha !== headSha) {
      // Only when the old head is still an ancestor (no force-push or rebase since).
      const ancestor = await git(['merge-base', '--is-ancestor', sinceSha, prRef], { cwd: repoDir, token, signal }).then(() => true, () => false);
      if (ancestor) {
        // Limited to the PR's own files, so a merge of the base branch does not count as new work.
        const prFiles = (await git(['diff', '--name-only', mergeBase, prRef], { cwd: repoDir, token, signal })).split('\n').filter(Boolean);
        sinceDiff = prFiles.length ? await git(['diff', '--no-color', '--find-renames', sinceSha, prRef, '--', ...prFiles], { cwd: repoDir, token, signal }) : '';
      }
    }
    return { worktree, headSha, baseRef, diff, sinceDiff, commits };
  });
}

export interface LocalCheckout extends Checkout {
  branch: string;
  originUrl: string;
  /** `git config user.name`, or "local". */
  author: string;
  /** What the reader should know about the base, e.g. that it could not be refreshed. */
  baseNotes: string[];
  /** This repo's remote-tracking ref had to stand in for its branch on GitHub, so the diff may be wrong. */
  baseStale: boolean;
}

const validRef = (ref: string) => REF_PATTERN.test(ref) && !ref.startsWith('-') && !ref.includes('..');

/** A base fetch that hangs must not hold a review forever: it falls back to the local ref. */
const BASE_FETCH_MS = 120_000;

/**
 * Checks out the committed work of a local branch for review. Only reads the user's repo (never
 * fetches, never adds refs or worktrees there): the review copy is a `--shared` clone at HEAD under
 * `dataDir`, so uncommitted edits stay out and the user can keep working. The diff is
 * `merge-base(base, HEAD)..HEAD`; base defaults to `origin/HEAD`.
 *
 * The base is fetched from `remote` into the copy, because the user's own refs can be stale or
 * can come from a remote that no longer fetches. When that fails the local ref is used and `baseNotes`
 * says so; `baseStale` is set when that ref is a remote-tracking copy of this repo's branch.
 *
 * `base` is what someone typed: `origin-https/develop` names `develop` on that remote when that ref
 * exists. If the remote is another repo (`remote.owns` says no), its ref is used as is, since this
 * repo's `develop` is a different branch. `prBase` is a PR's base, always a plain branch name, and
 * is used when `base` is not given.
 */
export async function prepareLocalCheckout(input: { path: string; base?: string; prBase?: string; dataDir: string; signal?: AbortSignal; sinceSha?: string; remote?: { url: string; token?: string; owns: (remoteUrl: string) => boolean } }): Promise<LocalCheckout> {
  const { dataDir, signal, sinceSha } = input;
  const run = (args: string[], cwd: string) => git(args, { cwd, signal }).then((out) => out.trim());
  const top = await run(['rev-parse', '--show-toplevel'], input.path).catch(() => {
    throw new Error(`${input.path} is not a git checkout.`);
  });
  const originUrl = await run(['remote', 'get-url', 'origin'], top).catch(() => {
    throw new Error('This checkout has no origin remote.');
  });
  const branch = await run(['symbolic-ref', '--short', 'HEAD'], top).catch(() => {
    throw new Error('HEAD is detached. Check out a branch first.');
  });
  const author = (await run(['config', 'user.name'], top).catch(() => '')) || 'local';

  const exists = (ref: string) => run(['rev-parse', '--verify', '--quiet', ref], top).then(() => true, () => false);
  const plainBranch = (b: string) => [`refs/remotes/origin/${b}`, `refs/heads/${b}`];
  const prBase = input.prBase && validRef(input.prBase) ? input.prBase : undefined;

  let baseRef: string;
  let localRefs: string[];
  let canFetch = !!input.remote;
  let foreign = false;
  if (input.base) {
    if (!validRef(input.base)) throw new Error('Invalid base branch name.');
    const named = input.base;
    const remoteName = (await run(['remote'], top)).split('\n').find((r) => r && named.startsWith(`${r}/`));
    if (remoteName && (await exists(`refs/remotes/${named}`))) {
      localRefs = [`refs/remotes/${named}`];
      const remoteUrl = await run(['remote', 'get-url', remoteName], top).catch(() => '');
      if (input.remote?.owns(remoteUrl)) {
        baseRef = named.slice(remoteName.length + 1);
      } else {
        baseRef = named;
        canFetch = false;
        foreign = !!input.remote;
      }
    } else {
      baseRef = named;
      localRefs = plainBranch(named);
    }
  } else if (prBase) {
    baseRef = prBase;
    localRefs = plainBranch(prBase);
  } else {
    const head = await run(['symbolic-ref', 'refs/remotes/origin/HEAD'], top).catch(() => {
      throw new Error('Could not tell the base branch (origin/HEAD is not set). Pass base, e.g. "develop".');
    });
    baseRef = head.replace(/^refs\/remotes\/origin\//, '');
    localRefs = [head];
  }

  const headSha = await run(['rev-parse', 'HEAD'], top);

  // Folder name plus a short hash of the path: two checkouts with the same folder name never share a copy.
  const name = `${path.basename(top).replace(/[^A-Za-z0-9_.-]/g, '_')}-${createHash('sha1').update(top).digest('hex').slice(0, 8)}`;
  const worktree = path.join(dataDir, 'local', `${name}__${branch.replace(/[^A-Za-z0-9_.-]/g, '_')}`);
  await fs.rm(worktree, { recursive: true, force: true });
  await fs.mkdir(path.dirname(worktree), { recursive: true });
  await git(['clone', '--quiet', '--shared', '--no-checkout', top, worktree], { signal });
  try {
    await git(['checkout', '--quiet', '--detach', headSha], { cwd: worktree, signal });

    const baseNotes: string[] = [];
    const fetchedRef = 'refs/rds/base';
    const fetched = input.remote && canFetch
      ? await git(['fetch', '--force', '--no-tags', input.remote.url, `+refs/heads/${baseRef}:${fetchedRef}`], { cwd: worktree, token: input.remote.token, signal: signal ?? AbortSignal.timeout(BASE_FETCH_MS) }).then(
          () => true,
          () => false
        )
      : false;
    let baseSha: string;
    let baseStale = false;
    if (fetched) {
      baseSha = await run(['rev-parse', fetchedRef], worktree);
    } else {
      let found: string | undefined;
      for (const ref of localRefs) {
        if (await exists(ref)) {
          found = ref;
          break;
        }
      }
      if (!found) throw new Error(`Base branch "${input.base ?? baseRef}" not found locally or on origin.`);
      baseSha = await run(['rev-parse', found], top);
      if (found.startsWith('refs/heads/')) {
        baseNotes.push(`${baseRef} is not on GitHub or could not be fetched, so the diff uses the local branch ${found} (${baseSha.slice(0, 7)}).`);
      } else {
        baseNotes.push(`${baseRef} could not be refreshed from GitHub, so the diff uses the local ${found} (${baseSha.slice(0, 7)}), which may be stale.`);
        baseStale = !foreign;
      }
    }

    const mergeBase = await run(['merge-base', baseSha, headSha], worktree);
    if (mergeBase === headSha) throw new Error(`Nothing to review: no commits on ${branch} since ${baseRef}.`);
    const diff = await git(['diff', '--no-color', '--find-renames', mergeBase, headSha], { cwd: worktree, signal });
    const commits = commitLog(await git(['log', '--no-merges', '--format=- %s%n%b', `${mergeBase}..${headSha}`], { cwd: worktree, signal }).catch(() => ''));

    let sinceDiff: string | undefined;
    if (sinceSha && /^[0-9a-f]{40}$/.test(sinceSha) && sinceSha !== headSha) {
      const ancestor = await run(['merge-base', '--is-ancestor', sinceSha, headSha], worktree).then(() => true, () => false);
      if (ancestor) {
        const files = (await run(['diff', '--name-only', mergeBase, headSha], worktree)).split('\n').filter(Boolean);
        sinceDiff = files.length ? await git(['diff', '--no-color', '--find-renames', sinceSha, headSha, '--', ...files], { cwd: worktree, signal }) : '';
      }
    }

    await fs.mkdir(path.join(worktree, REVIEW_DIR), { recursive: true });
    await fs.writeFile(path.join(worktree, REVIEW_DIR, 'pr.diff'), diff, 'utf-8');
    return { worktree, headSha, baseRef, baseNotes, baseStale, diff, sinceDiff, commits, branch, originUrl, author };
  } catch (err) {
    await removeLocalCheckout(worktree);
    throw err;
  }
}

/** Removes a local review copy; errors are ignored. */
export async function removeLocalCheckout(worktree: string): Promise<void> {
  await fs.rm(worktree, { recursive: true, force: true }).catch(() => undefined);
}

export interface StandardsFile {
  path: string;
  text: string;
}

const RULE_FILES = ['AGENTS.md', 'CLAUDE.md'];
const STANDARD_FILES = ['CONTRIBUTING.md', 'bsconfig.json', 'bslint.json', 'manifest'];
const PER_STANDARD_CHARS = 6000;
const TOTAL_STANDARD_CHARS = 24000;
const LINKED_DOCS_PER_RULE = 3;

/** A test file or test helper: under a tests/specs folder, or named *.spec.* / *.test.*. */
export function isTestPath(p: string): boolean {
  const lower = p.toLowerCase();
  return /(^|\/)(tests?|specs?|__tests__)\//.test(lower) || /\.(spec|test)\./.test(lower);
}

/**
 * The nearest AGENTS.md / CLAUDE.md above each changed file, the root left out: the ones over the
 * most changed files first, then by path. Pure on `exists`; pinned by verify-review.ts.
 */
export function nestedRuleFiles(changed: string[], exists: (rel: string) => boolean): string[] {
  const covers = new Map<string, number>();
  for (const p of changed) {
    const dirs = p.split('/').slice(0, -1);
    for (const name of RULE_FILES) {
      for (let i = dirs.length; i > 0; i--) {
        const rel = `${dirs.slice(0, i).join('/')}/${name}`;
        if (!exists(rel)) continue;
        covers.set(rel, (covers.get(rel) ?? 0) + 1);
        break;
      }
    }
  }
  return [...covers].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([rel]) => rel);
}

/** `text` cut to `max` chars at the last heading before it (mid-section only when no heading is near). Pure. */
export function cutAtHeading(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = text.lastIndexOf('\n#', max);
  return `${text.slice(0, at > max / 2 ? at : max)}\n… (truncated; open the file for the rest)`;
}

/** Markdown docs a rule file links to, repo-relative, that exist in the checkout. */
function linkedDocs(rule: string, text: string, exists: (rel: string) => boolean): string[] {
  const out: string[] = [];
  for (const [, target] of text.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
    if (/^[a-z]+:/i.test(target)) continue;
    const rel = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join(path.posix.dirname(rule), target));
    if (rel.startsWith('..') || out.includes(rel) || !exists(rel)) continue;
    out.push(rel);
    if (out.length >= LINKED_DOCS_PER_RULE) break;
  }
  return out;
}

/**
 * The repo's own rules and Roku project config, read from the checkout: the root AGENTS.md and
 * CLAUDE.md, then the nearest nested ones above `changed` with the docs they link to, then the
 * rest. The root rule files share half the budget; every other file gets PER_STANDARD_CHARS.
 * Nested rules always get read, since the root files cannot take more than half.
 * Every cut falls on a heading where one is near.
 */
export async function readStandards(worktree: string, changed: string[] = []): Promise<StandardsFile[]> {
  const inside = (rel: string) => {
    const abs = path.resolve(worktree, rel);
    return abs.startsWith(worktree + path.sep) ? abs : null;
  };
  const exists = (rel: string) => {
    const abs = inside(rel);
    return !!abs && existsSync(abs);
  };
  const nested = nestedRuleFiles(changed, exists);
  const candidates: { rel: string; rule: boolean }[] = [...RULE_FILES, ...nested].map((rel) => ({ rel, rule: true }));
  candidates.push(...STANDARD_FILES.map((rel) => ({ rel, rule: false })));
  try {
    const rules = (await fs.readdir(path.join(worktree, '.cursor', 'rules'))).filter((f) => /\.(mdc|md)$/.test(f)).sort().slice(0, 10);
    candidates.push(...rules.map((f) => ({ rel: `.cursor/rules/${f}`, rule: false })));
  } catch {
    // No Cursor rules in this repo.
  }
  const files: StandardsFile[] = [];
  const seen = new Set<string>();
  const texts = new Set<string>();
  let total = 0;
  let rootRules = 0;
  for (let i = 0; i < candidates.length; i++) {
    const { rel, rule } = candidates[i];
    const room = TOTAL_STANDARD_CHARS - total;
    if (room < 500) break;
    const abs = inside(rel);
    if (!abs || seen.has(rel)) continue;
    seen.add(rel);
    let text: string;
    try {
      text = await fs.readFile(abs, 'utf-8');
    } catch {
      continue; // Not present in this repo.
    }
    // A CLAUDE.md that repeats AGENTS.md (or a symlink) adds nothing.
    if (texts.has(text)) continue;
    texts.add(text);
    // Docs a nested rule file points to for its area come right after it, at the per-file cap.
    if (nested.includes(rel)) candidates.splice(i + 1, 0, ...linkedDocs(rel, text, exists).map((doc) => ({ rel: doc, rule: false })));
    const root = rule && !rel.includes('/');
    const cap = root ? TOTAL_STANDARD_CHARS / 2 - rootRules : PER_STANDARD_CHARS;
    if (cap < 500) continue;
    text = cutAtHeading(text, Math.min(cap, room));
    if (root) rootRules += text.length;
    total += text.length;
    files.push({ path: rel, text });
  }
  return files;
}

/** Long functions the diff adds or edits in changed BrightScript files, as a prompt block ('' when none). */
export async function longFunctionsBlock(worktree: string, diff: string, limit = 50): Promise<string> {
  const hits: string[] = [];
  for (const [rel, changed] of addedLines(diff)) {
    if (!/\.(brs|bs)$/i.test(rel)) continue;
    const abs = path.resolve(worktree, rel);
    if (!abs.startsWith(worktree + path.sep)) continue;
    const text = await fs.readFile(abs, 'utf-8').catch(() => null);
    if (text === null) continue;
    for (const f of longFunctions(text, changed, limit)) hits.push(`- ${rel}:${f.start}-${f.end} ${f.name} (${f.lines} lines)`);
  }
  if (!hits.length) return '';
  return `Functions over ${limit} lines that this change adds or edits (counted from the checkout, not estimated):
${hits.join('\n')}
Hold them to the repository's function-length rule if its standards set one; otherwise ignore this list.`;
}

/** Up to this much changed-file content goes into the prompt; bigger PRs get a file list plus the diff on disk. */
export const INLINE_FILES_BUDGET = 70_000;
const INLINE_FILE_MAX = 25_000;

/** App code first (what reviewers read anyway), then other code, then tests, then config and data. */
function inlinePriority(p: string): number {
  const lower = p.toLowerCase();
  if (isTestPath(p)) return 2;
  if (/\.(brs|bs|xml)$/.test(lower)) return 0;
  if (/\.(ts|js|mjs|cjs|sh|py)$/.test(lower)) return 1;
  return 3;
}

/**
 * Current content of changed files within the budget (app code first, smaller first within a
 * group), so agents need not spend turns opening them. Skips deleted, binary and oversized files.
 */
export async function readChangedFiles(worktree: string, paths: string[], budget = INLINE_FILES_BUDGET): Promise<{ path: string; text: string }[]> {
  const sized: { path: string; size: number }[] = [];
  for (const p of paths) {
    const abs = path.resolve(worktree, p);
    if (!abs.startsWith(worktree + path.sep)) continue;
    const stat = await fs.stat(abs).catch(() => null);
    if (stat?.isFile() && stat.size <= INLINE_FILE_MAX) sized.push({ path: p, size: stat.size });
  }
  const out: { path: string; text: string }[] = [];
  let used = 0;
  for (const f of sized.sort((a, b) => inlinePriority(a.path) - inlinePriority(b.path) || a.size - b.size)) {
    if (used + f.size > budget) continue;
    const text = await fs.readFile(path.resolve(worktree, f.path), 'utf-8').catch(() => null);
    if (text === null || text.includes('\u0000')) continue;
    out.push({ path: f.path, text });
    used += f.size;
  }
  return out;
}
