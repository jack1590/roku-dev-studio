/**
 * Pure helpers for the review tools in the MCP server: job ids the agent passes back, which
 * project a repo belongs to, the GitHub repo behind a git remote, and the findings view an agent
 * reads (with the comment text that would actually post). No Electron, no file access.
 */

import { isAbsolute } from 'path';

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export type ReviewJobId =
  | { kind: 'pr'; projectId: string; repo: string; number: number }
  | { kind: 'local'; projectId: string; repo: string; branch: string };

export function encodeJobId(id: ReviewJobId): string {
  return id.kind === 'pr' ? `pr:${id.projectId}:${id.repo}#${id.number}` : `local:${id.projectId}:${id.repo}:${id.branch}`;
}

export function parseJobId(s: string): ReviewJobId | null {
  const pr = /^pr:([^:]+):([^:#]+)#(\d+)$/.exec(s);
  if (pr) {
    const number = Number(pr[3]);
    return REPO_PATTERN.test(pr[2]) && Number.isInteger(number) && number > 0 ? { kind: 'pr', projectId: pr[1], repo: pr[2], number } : null;
  }
  const local = /^local:([^:]+):([^:]+):(.+)$/.exec(s);
  if (local && REPO_PATTERN.test(local[2])) return { kind: 'local', projectId: local[1], repo: local[2], branch: local[3] };
  return null;
}

/** `owner/name` for a GitHub remote URL (https, scp-style or ssh), else null. Credentials in the URL are dropped, never returned. */
export function parseGitHubRemote(url: string): string | null {
  const bare = url.trim().replace(/^(https|ssh):\/\/[^/@]*@/, '$1://');
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(bare);
  return m && REPO_PATTERN.test(m[1]) ? m[1] : null;
}

/** The project whose repos include `repo`; ambiguous unless `projectId` picks one. */
export function resolveProject(repo: string, projects: { id: string; name: string; repos?: string[] }[], projectId?: string): { ok: true; projectId: string; repo: string } | { ok: false; error: string } {
  // GitHub names are case-insensitive; the project's spelling is returned, so results key the same as the PR list's.
  const listed = (p: { repos?: string[] }) => (p.repos ?? []).find((r) => r.toLowerCase() === repo.toLowerCase());
  if (projectId) {
    const chosen = projects.find((p) => p.id === projectId);
    if (!chosen) return { ok: false, error: `No project with id "${projectId}".` };
    const name = listed(chosen);
    return name ? { ok: true, projectId, repo: name } : { ok: false, error: `${repo} is not in project ${chosen.name}. Add it in Settings → Projects.` };
  }
  const matches = projects.filter((p) => listed(p));
  if (matches.length === 1) return { ok: true, projectId: matches[0].id, repo: listed(matches[0])! };
  if (!matches.length) return { ok: false, error: `No Dev Studio project lists ${repo}. Add it in Settings → Projects.` };
  return { ok: false, error: `${repo} is in more than one project (${matches.map((p) => `${p.name} [${p.id}]`).join(', ')}). Pass projectId.` };
}

/** Bump when stored local reviews can no longer be trusted as a starting point. */
export const LOCAL_REVIEW_VERSION = 2;

/**
 * The stored local review a new run may build on. A review of another base judged another diff, so
 * its findings must not be re-checked into this one. The same goes for a review that had to use a
 * base it could not refresh, and for version 1, which could do that without saying so.
 */
export function reusableLocalReview<T extends { version: number; base: string; baseStale?: boolean }>(stored: T | null, baseRef: string): T | null {
  return stored && stored.version === LOCAL_REVIEW_VERSION && stored.base === baseRef && !stored.baseStale ? stored : null;
}

export interface DraftSource {
  id: string;
  postId?: string;
  title: string;
  detail: string;
  status: string;
  severity: string;
  confidence?: number;
  file?: string;
  line?: number;
  endLine?: number;
  comment?: string;
}

export interface McpFinding {
  /** Post id: what `review_post` takes. */
  id: string;
  title: string;
  detail: string;
  status: string;
  severity: string;
  confidence?: number;
  file?: string;
  line?: number;
  endLine?: number;
  /** The text that would post: the user's saved edit, else the AI's draft. */
  comment?: string;
  posted: boolean;
  postedUrl?: string;
  postable: boolean;
}

export function draftView(result: { headSha: string; findings: DraftSource[] }, posting: { edits: Record<string, string>; posted: Record<string, { url?: string }> }): McpFinding[] {
  return result.findings.map((f) => {
    const id = f.postId ?? f.id;
    const comment = posting.edits[id] ?? f.comment;
    const done = posting.posted[id];
    return {
      id,
      title: f.title,
      detail: f.detail,
      status: f.status,
      severity: f.severity,
      ...(f.confidence !== undefined ? { confidence: f.confidence } : {}),
      ...(f.file ? { file: f.file } : {}),
      ...(f.line ? { line: f.line } : {}),
      ...(f.endLine ? { endLine: f.endLine } : {}),
      ...(comment ? { comment } : {}),
      posted: !!done,
      ...(done?.url ? { postedUrl: done.url } : {}),
      postable: (f.status === 'issue' || f.status === 'needs-device') && !!comment?.trim(),
    };
  });
}

/**
 * The checks `review_post` runs before anything reaches GitHub, in order: posting key, PR (not
 * local) review, saved review, the same review run the caller read (head and finish time), known
 * postable ids. Ids already posted pass: posting skips them.
 */
export function checkPostRequest(input: {
  keySet: boolean;
  keyMatches: boolean;
  jobId: ReviewJobId | null;
  storedHeadSha: string | null;
  storedFinishedAt: number | null;
  findings: McpFinding[] | null;
  headSha: unknown;
  finishedAt: unknown;
  ids: unknown;
}): { ok: true; ids: string[] } | { ok: false; status: number; error: string } {
  if (!input.keySet || !input.keyMatches) {
    return { ok: false, status: 403, error: 'Posting is not enabled for this client. Set a posting key in Dev Studio → Settings → MCP Server and pass it to this client as RDS_POST_KEY.' };
  }
  if (!input.jobId) return { ok: false, status: 400, error: 'Unknown jobId.' };
  if (input.jobId.kind !== 'pr') return { ok: false, status: 400, error: 'Local reviews are never posted.' };
  if (!input.storedHeadSha || !input.findings) return { ok: false, status: 404, error: 'No finished review for this PR yet.' };
  // Head and finish time: a re-review without new commits keeps the head but drafts new comments.
  if (input.headSha !== input.storedHeadSha || input.finishedAt !== input.storedFinishedAt) {
    return { ok: false, status: 409, error: `The review changed since you read it (now at ${input.storedHeadSha.slice(0, 7)}). Call review_get again and get approval for the new comments.` };
  }
  const ids = Array.isArray(input.ids) ? input.ids.filter((id): id is string => typeof id === 'string') : [];
  if (!ids.length) return { ok: false, status: 400, error: 'Pass ids: the finding ids the user approved.' };
  const postable = new Set(input.findings.filter((f) => f.postable).map((f) => f.id));
  const bad = ids.filter((id) => !postable.has(id));
  if (bad.length) return { ok: false, status: 400, error: `Not postable on this review: ${bad.join(', ')}. Nothing was posted.` };
  return { ok: true, ids };
}

/**
 * The head a new review reviews from: the last review's, when it was complete and neither the
 * project ("Re-review only what changed" off) nor this call (`full`) asks for a full review.
 */
export function reviewSince(stored: { result: { headSha: string; lostLenses?: string[] } } | null, opts: { incrementalReview?: boolean; full?: boolean }): string | undefined {
  return !opts.full && opts.incrementalReview !== false && stored && !stored.result.lostLenses?.length ? stored.result.headSha : undefined;
}

/** Head of the newest full pass behind a saved result; results from before 1.10.0 lack the field, so a full one counts as its own. */
export function lastFullOf(result: { headSha: string; lastFullSha?: string; incremental?: unknown }): string | undefined {
  return result.lastFullSha ?? (result.incremental ? undefined : result.headSha);
}

/**
 * Findings the PR's review left open (not dismissed, not CI) that the branch's own review does not
 * have open: a local review re-checks these too, so its gate does not miss what the PR review found.
 * Same identity as the judge's re-check: the finding id. A branch dismissal newer than the PR review
 * stands: it is the ruling on the PR's open copy, which would otherwise come back every round.
 */
export function prOnlyOpen<T extends { id: string; status: string; ci?: unknown }>(own: { findings: T[]; finishedAt: number } | undefined, pr: { findings: T[]; finishedAt: number } | undefined): T[] {
  if (!pr) return [];
  const ownNewer = !!own && own.finishedAt > pr.finishedAt;
  const ownHas = new Set((own?.findings ?? []).filter((f) => !f.ci && (f.status !== 'dismissed' || ownNewer)).map((f) => f.id));
  return pr.findings.filter((f) => f.status !== 'dismissed' && !f.ci && !ownHas.has(f.id));
}

/**
 * The draft title and description a local review reads when there is no PR description yet:
 * `description` as given, or the markdown file at the absolute path `descriptionFile`.
 */
export function readDraft(input: { title?: string; description?: string; descriptionFile?: string }, readFile: (absPath: string) => string): { ok: true; title?: string; description?: string } | { ok: false; error: string } {
  if (input.description !== undefined && input.descriptionFile !== undefined) return { ok: false, error: 'Pass description or descriptionFile, not both.' };
  const title = input.title !== undefined ? { title: input.title } : {};
  if (input.descriptionFile === undefined) return { ok: true, ...title, ...(input.description !== undefined ? { description: input.description } : {}) };
  if (!isAbsolute(input.descriptionFile)) return { ok: false, error: 'descriptionFile must be an absolute path to a markdown file.' };
  try {
    return { ok: true, ...title, description: readFile(input.descriptionFile) };
  } catch (err) {
    return { ok: false, error: `Could not read descriptionFile ${input.descriptionFile}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export type DescriptionSource = 'pr' | 'draft' | 'none';

/** The title and description a local review reads: the open PR's own win, the caller's draft fills in. */
export function reviewDescription(pr: { title: string; body: string | null } | undefined, draft: { title?: string; description?: string }): { title: string; body: string; descriptionSource: DescriptionSource } {
  // A blank body (GitHub can return '') or an empty draft file is no description.
  const descriptionSource: DescriptionSource = pr?.body?.trim() ? 'pr' : draft.description?.trim() ? 'draft' : 'none';
  const body = descriptionSource === 'pr' ? pr!.body! : descriptionSource === 'draft' ? draft.description! : '';
  return { title: pr?.title ?? draft.title ?? '', body, descriptionSource };
}

/** How many local results per branch are kept under history/, the latest included. */
export const LOCAL_HISTORY = 30;

/** The saved local results (`<finishedAt>-<headSha>.json`, or `<finishedAt>.json` from before) past the newest `keep`, oldest first: the ones to delete. */
export function olderLocalResults(names: string[], keep: number): string[] {
  const results = names.filter((n) => /^\d+(-[0-9a-f]{40})?\.json$/.test(n)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  return results.slice(0, Math.max(0, results.length - keep));
}
