/**
 * Prompts for the three reviewers and the judge. Written for Roku (BrightScript / SceneGraph)
 * codebases. Each reviewer gets one lens so three models buy three perspectives; the judge
 * verifies against the checkout, and anything the code alone cannot settle is marked for a device
 * check instead of being reported as fact.
 */

import type { StandardsFile } from './git';

export type LensId = 'correctness' | 'security' | 'roku' | 'tests';

export const LENSES: Record<LensId, { label: string; brief: string }> = {
  correctness: {
    label: 'correctness',
    brief: `Your lens is CORRECTNESS. Hunt for code that does the wrong thing: inverted or incomplete conditions, off-by-one and boundary errors, unhandled invalid/empty values (BrightScript \`invalid\`, missing AA keys, empty arrays), wrong types compared or coerced (string vs integer, Integer vs Float division), error paths that leave state half-updated, silent failure paths (input rejected or an operation failing with no log, message or fallback the user or developer can see; return values that callers ignore), wrong order of operations, and broken contracts with callers the diff did not update. Trace real values through the changed code instead of reading it for plausibility.`,
  },
  security: {
    label: 'security & data',
    brief: `Your lens is SECURITY AND DATA. Hunt for secrets, tokens or credentials in code, logs or analytics; untrusted input (deep-link params, API responses, registry values) used without validation; unsafe URL building or string concatenation into requests; personal data logged or sent where it should not be; registry/storage writes that can corrupt or lose user data; unbounded reads or downloads; and anything that widens what a caller or deep link is allowed to do. If the diff touches none of these surfaces (deep-link or input params, network requests, registry/storage, logging/analytics, auth, secrets), review the diff itself and reply without exploring the repository.`,
  },
  roku: {
    label: 'Roku platform & maintainability',
    brief: `Your lens is the ROKU PLATFORM and MAINTAINABILITY. Check the change against how SceneGraph actually runs:
- Threads: blocking work (roUrlTransfer sync calls, sleep, wait on ports, heavy loops, file IO) must not run on the render thread. Task nodes must be started and stopped deliberately (control = "RUN" / "STOP"). Reading or writing render-thread node fields from a Task causes a rendezvous; flag rendezvous inside loops or on hot paths.
- Observers: observeField / observeFieldScoped must be paired with unobserve when the owner goes away or re-initialises; re-observing without unobserving fires callbacks more than once. Watch m.global field churn and observers on fields that change every frame.
- Node lifecycle and memory: removed children still referenced from m or fields, components holding their own m in cycles, timers not stopped, Video and ContentNode trees that only grow, screens pushed without being torn down.
- Focus and keys: setFocus after dialogs, overlays and screen changes; onKeyEvent returning true only when the key was handled; back-key behaviour; deep-link entry paths.
- Playback: Video state transitions, content metadata, bookmarks/resume, and ad integrations (RAF must run in a Task with its own message port).
- Manifest and config: version bumps, bs_const flags, ui_resolutions, assets.
- BrightScript pitfalls: case-insensitive field names, AA iteration order, invalid vs uninitialized, crashes in Run/init paths. addFields silently ignores a field that already exists; assigning a field the node never declared is dropped; free functions in a test suite that is not an @SGNode suite cache state on the script-level m; an untyped config value compared with \`= true\` raises when it holds a string; an array written into a string field; a method called on an injected object without checking it exists; a logger or callFunc call per event (e.g. RPF_Logger() or callFunc in an observer) is a rendezvous each time.
Then maintainability: duplicated logic, misleading names, dead code, and changes that break callers or conventions this repository declares (say which rule or file establishes it).`,
  },
  tests: {
    label: 'test strength & isolation',
    brief: `Your lens is TEST STRENGTH and ISOLATION. For every test case the diff adds or changes:
(1) Name the production branch it claims to cover, and say whether deleting that branch or inverting its condition makes the test fail. If not, report it. Patterns: assertTrue(true); >= 0 or > 0 on a deterministic value; a call with no assertion; a count-only assertion where a sibling asserts names; an assertion on a precondition that already holds.
(2) A test that pins known-wrong behaviour must be quarantined per the repository's rule (for example a [legacy] tag). One quarantined case does not cover its siblings.
(3) For shared-node or shared-fixture suites, list every node field, global field, script-level cache and observer that the code under test or the test writes. Check that setup and teardown reset each one. The suite must pass run alone and in any order. Read the inherited setup chain (base suites' beforeEach) and flag setup that duplicates or fights it.
(4) Every wait or polling loop in a test must be bounded, so a regression fails instead of hanging the run.
(5) A new suite for function F: grep for other suites that describe F and flag overlapping cases. Check the suite's tags against the repository's tag rules and the coverage excludes.
(6) After reporting any of these, sweep the rest of the diff for the same pattern.`,
  },
};

/** Extra checks for Node, CI and shell changes, added to the correctness and security briefs. */
const SCRIPT_CHECKS = `This change touches scripts or CI (.js/.ts/.sh/.yml). Also check: a child process's close(code, signal) is handled (a signal kill is not success) and timers are cleared on every exit path; cleanup in finally blocks that can itself throw unchecked; containment of every path-like flag or argument (no escaping the intended folder); lookups on user input that can hit prototype keys (__proto__, constructor); if/else-if chains where an earlier branch shadows a later one, and exported functions nothing calls; local branch vs origin/ ref resolution; workflow inputs interpolated straight into shell; documented CLI usage that the input guards reject or let through differently.`;
const SCRIPT_FILE = /\.(js|mjs|cjs|ts|sh|ya?ml)\b/i;

export interface PromptContext {
  repo: string;
  prNumber: number;
  title: string;
  body: string;
  author: string;
  baseRef: string;
  headRef: string;
  inventory: string;
  diffNotes: string[];
  diff: string;
  standards: StandardsFile[];
  wikiBlock: string;
  instructions: string;
  /** Re-review after new commits: the diff shows only the commits since this head. */
  sinceSha?: string;
  /** Current content of changed files, for small PRs, so agents need not open them. */
  files?: { path: string; text: string }[];
  /** What CI says about the head commit (see ci.ts). */
  ciBlock?: string;
  /** The JIRA ticket the PR implements, or why there is none (see jira.ts). */
  ticketBlock?: string;
  /** Findings the team dismissed before in this repo: not to be raised again. */
  dismissedBlock?: string;
  /** The PR's existing threads and replies (see discussion.ts); judge only. */
  discussionBlock?: string;
  /** Test files this PR adds or changes; the only tests a device check may run. */
  prTests?: string[];
  /** Subjects and bodies of the commits under review, for checking their claims against the diff. */
  commits?: string;
  /** Functions the change adds or edits that run past the length limit, counted (see diff.ts longFunctions). */
  longFunctionsBlock?: string;
}

const READ_ONLY = `You can read any file in the repository (it is your working directory) with your read, grep, glob, ls and search tools. You cannot run commands or edit files. Read the code around each change before judging it: a finding confirmed by reading the code is worth far more than one inferred from the diff.
Read economically, it costs on every later turn: find the spot first (grep or search), then read only the line range you need instead of the whole file; read a whole file only when it is short or you truly need all of it. Never re-read what you already have, including the changed files shown below.`;

const SEVERITY = `Severity: "critical" = crash, data loss, security hole, or broken playback for users; "major" = wrong behaviour users will notice; "minor" = real but limited impact (edge case, maintainability cost); "info" = an observation worth knowing, not a problem. A duplicated or incorrect output value (a log, metric, event or returned field) is at least "minor".`;

const LOCATION = `Location: "file" is the repository-relative path exactly as the diff spells it, "line" (and optional "endLine") a line number in the NEW version of the file. Point at a changed line whenever you can.`;

/** Reading discipline: input tokens (agents re-reading the repo) are almost all of a review's cost. */
const FOCUS = `Work from the diff. Open a file only to check a specific suspicion: the changed files, and the callers or callees of what changed. Do not survey the repository or read files unrelated to the change. Batch lookups (one grep for several names) instead of many single searches. Stop once your lens has nothing more to find in this change, but only after the contract and pattern sweep below.`;

/** Checks every reviewer runs whatever its lens: generic, so they apply to any repository. */
const ALWAYS_CHECK = `Whatever your lens, also check these, and only for what this change adds or alters:
- Wiring: for each new or changed entry point (event, message, command, route, handler, public function, config key), find who emits or calls it and under which feature flags, config gates or preconditions. If the new code relies on a gate or another component being active, check that the flag's own dependency rules (validators, defaults, docs) guarantee it. If the change attaches a listener, observer or subscription later than before (deferred, lazy, after a gate), check what state the observed object can already be in at that moment: events or transitions it already went through are missed, so the listener may start from the wrong state.
- Docs the repo keeps: if the repository documents what this change adds or changes (contract or API docs, registries or lists of types, changelogs, READMEs, schema files), check those were updated to match.
- Comments: check that code comments the change adds or touches refer to things that exist, with their real names, and still describe what the code does.
- Contract changes: when the change alters what a function returns, which flag a reader checks, or splits one state flag into two, grep every caller and reader in the repository. For each, say what it does with the new value, including state it wrote before an early return. Newly wired observers: follow the handler into its early returns. Fixed patterns: grep for the same pattern elsewhere and list the other sites.
- Claims: check what the PR description and the commit messages say the change does, or no longer contains, against the diff. A claim the code contradicts is a finding; quote the claim.
- Tests: every test case the change adds (e.g. a Rooibos @it) must fail if the behaviour it names regresses. A test added or changed to cover a fix must drive the real entry point the fix protects (the public function, handler or event path a caller uses), not only a helper it calls; otherwise it passes even if the entry point regresses. Say which entry point it should call. Also, when the change alters behaviour on the default path (flag off, or every session or user, not only the new feature), a test must cover that default path.`;

const NOISE = `Do not report: style or formatting preferences that no repository rule requires, restatements of what the diff obviously does, praise, or the same problem twice.`;

const DESCRIPTION_MAX = 16_000;
/**
 * Authors answer earlier review rounds near the end of the description ("settled", "remaining
 * items"), so a long one keeps its start and its end and drops the middle. Pure; pinned by verify-review.ts.
 */
export function clipDescription(body: string): string {
  if (body.length <= DESCRIPTION_MAX) return body;
  const head = 6_000, tail = DESCRIPTION_MAX - head;
  return `${body.slice(0, head)}\n\n… (${body.length - DESCRIPTION_MAX} characters of the description cut here) …\n\n${body.slice(-tail)}`;
}

function prBlock(ctx: PromptContext): string {
  const body = ctx.body.trim() ? clipDescription(ctx.body.trim()) : '(no description)';
  return `Repository: ${ctx.repo}
${ctx.prNumber ? `Pull request #${ctx.prNumber} by ${ctx.author}: ${ctx.title}` : `Local branch ${ctx.headRef} by ${ctx.author} (no pull request yet)`}
Branch: ${ctx.headRef} → ${ctx.baseRef}

PR description:
${body}${ctx.commits?.trim() ? `\n\nCommit messages:\n${ctx.commits.trim()}` : ''}`;
}

function standardsBlock(ctx: PromptContext): string {
  if (!ctx.standards.length) {
    return `Repository standards: none found (no AGENTS.md, CLAUDE.md, .cursor/rules, CONTRIBUTING.md, bsconfig.json or bslint.json). Use widely accepted Roku/BrightScript practice; do not invent house rules.`;
  }
  const scope = (p: string) => (/(^|\/)(AGENTS|CLAUDE)\.md$/.test(p) && p.includes('/') ? ` (applies to files under ${p.slice(0, p.lastIndexOf('/'))}/)` : '');
  return `Repository standards (read from the checkout; hold the change to these and name the rule when you cite one):
${ctx.standards.map((f) => `### ${f.path}${scope(f.path)}\n${f.text}`).join('\n\n')}`;
}

function teamBlock(ctx: PromptContext): string {
  const parts: string[] = [];
  if (ctx.instructions.trim()) parts.push(`## Team instructions (from the project settings; follow them)\n${ctx.instructions.trim()}`);
  if (ctx.wikiBlock.trim()) parts.push(ctx.wikiBlock.trim());
  return parts.join('\n\n');
}

function changeBlock(ctx: PromptContext): string {
  const notes = ctx.diffNotes.length ? `\nNot fully shown below (open the files if you need them):\n${ctx.diffNotes.map((n) => `- ${n}`).join('\n')}` : '';
  const scope = ctx.sinceSha
    ? `This is a re-review after new commits. The diff below is ONLY the commits since ${ctx.sinceSha.slice(0, 7)}, which was already reviewed; review those changes and the code they affect, not the rest of the PR. When the new commits change what a handler or reducer does (a new side effect, a new transition), also open the other code that reacts to the same events or changes the same state, even in files these commits did not touch: that is where interaction bugs hide. The whole PR diff is in .rds-review/pr.diff if you need context.`
    : `The whole PR diff is also in .rds-review/pr.diff, uncut, if something below is shortened.`;
  return `${scope}

Changed files${ctx.sinceSha ? ' in the new commits' : ''}:
${ctx.inventory}${notes}

--- DIFF ---
${ctx.diff}
--- END DIFF ---${filesBlock(ctx)}${ctx.longFunctionsBlock ? `\n\n${ctx.longFunctionsBlock}` : ''}`;
}

function filesBlock(ctx: PromptContext): string {
  if (!ctx.files?.length) return '';
  const numbered = (text: string) => text.split('\n').map((line, i) => `${i + 1}| ${line}`).join('\n');
  return `

Current content of the changed files (line-numbered, NEW version). Use these instead of opening them:
${ctx.files.map((f) => `--- FILE ${f.path} ---\n${numbered(f.text)}`).join('\n')}
--- END FILES ---`;
}

/** Everything the reviewers and the judge share, first, so same-model agents reuse the provider's prompt cache. */
function sharedContext(ctx: PromptContext): string {
  return `${prBlock(ctx)}
${ctx.ticketBlock ? `\n${ctx.ticketBlock}\n` : ''}
${standardsBlock(ctx)}

${teamBlock(ctx)}

${changeBlock(ctx)}
${ctx.ciBlock ? `\n${ctx.ciBlock}\n` : ''}${ctx.dismissedBlock ? `\n${ctx.dismissedBlock}\n` : ''}
${READ_ONLY}`;
}

/** Still-open findings of the previous review, for reviewers: code written to satisfy one is new code. */
function previousBlock(previous: PreviousFinding[]): string {
  if (!previous.length) return '';
  return `

Still-open findings from the previous review of this PR:
${previous.map((f) => `- ${f.id}: ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`).join('\n')}
Code written since to satisfy one of these is new code: review it as such, including what it now lets through. A fix is not proof; the judge rules on the findings themselves.`;
}

export function reviewerPrompt(ctx: PromptContext, lens: LensId, previous: PreviousFinding[] = []): string {
  const scripts = (lens === 'correctness' || lens === 'security') && SCRIPT_FILE.test(ctx.inventory) ? `\n${SCRIPT_CHECKS}` : '';
  return `${sharedContext(ctx)}

=== YOUR TASK ===
You are an expert Roku (BrightScript / SceneGraph) code reviewer. Review the pull request above and report actionable findings only.

${LENSES[lens].brief}${scripts}
Your lens says what to hunt for, not what you may report: if you notice something serious outside it, report it anyway.

${FOCUS}

${ALWAYS_CHECK}${previousBlock(previous)}

Do not guess about runtime behaviour. If a problem depends on timing, threads, rendering, focus, playback or memory over time and you cannot prove it from the code, still report it, but say exactly what would confirm it on a device in "deviceCheck".

${SEVERITY}
${LOCATION}
${NOISE}

Reply with ONE JSON object and nothing else:
{"findings":[{"severity":"info|minor|major|critical","file":"path","line":1,"endLine":1,"title":"short summary","detail":"what is wrong, why, and the fix","evidence":"the decisive code, quoted: path:line then up to 10 lines, from the diff or files you read (also the caller or helper that matters)","deviceCheck":"optional: what to observe on a device to confirm"}]}
If the change looks good, reply {"findings":[]}.`;
}

/** A finding from the previous review that the new commits may have fixed. */
export interface PreviousFinding {
  id: string;
  title: string;
  detail: string;
  severity: string;
  file?: string;
  line?: number;
}

const DISCUSSION_TASK = `Existing discussion: people may already have commented on this PR. Before keeping a finding, check the threads below.
- A thread already raises the same point: set "discussion.thread" to its id. Then:
  - it is resolved, or the reply settles it (a fix you can see in the code, or a sound reason): verdict "dismissed", reasoning starting "Settled in the PR discussion:".
  - the author replied but the reply is wrong or incomplete (check the code): keep it "real", leave "comment" empty, and write "discussion.reply": a short reply to the author's last message, in the comment style, saying what is still wrong and why.
  - nobody answered yet: keep it, "comment" empty, "discussion.reply" empty. It is already raised; never repeat it as a new comment.
- Use the discussion as context: decisions and constraints the author explained count as evidence.
- "reviewBody" must not repeat points already made in the discussion.`;

export function judgePrompt(ctx: PromptContext, findings: unknown[], previous: PreviousFinding[] = []): string {
  return `${sharedContext(ctx)}

=== YOUR TASK ===
You are a senior Roku engineer acting as the judge over three independent AI code reviews of the pull request above. Each reviewer had a different lens. Findings that several reviewers raised are already merged ("raisedBy" lists them); merge any remaining duplicates, verify each finding against the code, and rule.

Your job is to verify, not to review the PR again. Each finding carries "evidence": the code its reviewer quoted. Rule from that evidence, the diff and the changed files first. Open other files only when they do not settle it: a finding with no or partial evidence, or one whose truth depends on code outside the quote (a caller that may already validate, a helper that may handle invalid, an observer that may be unobserved elsewhere). Most false positives come from exactly that, so check those before ruling real. Do not hunt for new issues; add one only if you meet a serious problem while verifying.
Read the code around what you verify, not only the quoted lines:
- A code comment is intent, not proof. When it claims a reader or callee behaves a certain way, open that code before relying on it. If you still keep the finding, its comment must address the author's reasoning instead of ignoring it.
- Before ruling on "X defines Y" or "a later suite does Z", grep for it.
- Rule a test-strength finding "fixed" only when you can name, for each case and each sibling case with the same pattern, the production mutation that now fails it.
- Before dismissing a test-strength finding as fine or "nice to have", name the production mutation (a deleted branch, an inverted condition, a wrong value) that the test as written would catch. If you cannot name one, the finding is real.
- "Only a developer runs it", "local input" or "low impact" lowers severity; it does not make a real defect not worth acting on. Keep it, at minor or info.
- Order-dependent or leaking tests are defects even when today's order passes.
- A repository convention applies whatever the measured headroom.
- A finding that contradicts a claim in the PR description or a commit message is not harmless: the claim is wrong.
- When several defects were merged into one finding, rule each separately; keep the real ones.
- When a fix lands for a finding, re-verify the premise the fix relies on, and flag any per-call callFunc rendezvous it adds.
- When the same flaw applies to a sibling field, branch or path, cover them in the same finding instead of only the one quoted.
- When a finding depends on who sends, emits or calls something ("another task could send this event", "a caller could pass invalid"), search the repo for those senders or callers before ruling. Do not keep a finding as unsettled when a search would settle it.
- Before dismissing a finding with an ordering argument ("X can only happen after Y"), check the other orders too: the reverse sequence, and any other event, including from another feature or module, that reaches the same state. Dismiss only when every order is safe.
- When the change adds a side effect on a shared resource (a teardown, stop, cancel or reset of something other code also uses, like a shared video node, task, timer or cache), check every path that can trigger it, not only the one the change was written for.

No speculation. For each finding decide:
- "verdict": "real" when the code proves it, "dismissed" when the code disproves it or it is not worth acting on (say why).
- "needsDevice": true only when the code alone cannot settle it: it is plausible but its truth depends on runtime behaviour you cannot prove by reading code (threads and rendezvous, races and timing, rendering and layout, focus and key handling, playback state, memory growth, real API responses). A needsDevice finding is not reported as fact until a device run confirms it, so set it instead of guessing. When the value or path can be traced in the code (a default, an assignment, a constant), trace it and rule instead. Give "deviceCheck": the exact behaviour to observe and what evidence settles it (e.g. a console print to add and the value expected, a key sequence and the screen expected).
  Only set needsDevice when a device run of THIS PR can settle it. If the code that would trigger it is not wired up yet (a feature not registered, an event nothing emits, a later part of the work), it cannot be checked on a device now: keep it real, needsDevice false, severity "info", and word the comment as a question for the later part.
- "tests": for a needsDevice finding only, the test files of THIS PR that exercise it (from the list below), so a device run can execute them. Leave it empty when none does. Never ask for or plan new tests here; when a missing test matters, say so in the finding's comment instead.
- "confidence": 0 to 1, how sure you are after reading the code. 0.9+ only when you verified it.
Also say whether the whole PR deserves a manual device check even with no specific finding ("deviceRecommended"; shown to the reader, nothing runs automatically). A device run costs minutes on a shared TV, so keep it for real risk: true only when the change alters runtime behaviour in threading, playback, focus/navigation, deep links, app startup, or memory-sensitive screens AND there is a concrete behaviour that reading the code cannot settle. False for docs, tests, config, styling-only, renames, or small changes whose effect the code makes clear. When true, "deviceReason" names the exact behaviour to observe.

A suggested fix must not open a new path to a side effect. Before proposing one (e.g. "emit a teardown here"), check what else can reach that code; if the fix could fire in a case it was not meant for, say so in the comment or suggest a narrower fix.

Write the GitHub comments a human reviewer would post:
- "comment" on every finding you keep (verdict "real"): the exact text of an inline PR comment on that file and line. Follow the comment style in the team instructions when there is one. Otherwise: pointed and specific, one concrete ask ("Could we …?") rather than a list, no praise or filler. Write as a teammate: never mention AI, a judge, reviewers, lenses or confidence. For a needsDevice finding, phrase it as something to verify, not as fact.
- "reviewBody": the overall review comment for the PR, 1 to 4 short sentences or bullets in the same style, or "" when there is nothing to say beyond the inline comments. Never repeat a point an inline comment already makes.

${SEVERITY}
${LOCATION} Carry the location from the finding you kept and correct it against the diff when it is wrong.

${ctx.discussionBlock ? `${DISCUSSION_TASK}\n${ctx.discussionBlock}\n\n` : ''}Test files in this PR: ${ctx.prTests?.length ? ctx.prTests.join(', ') : 'none (so no device test can run; do not set "tests")'}

Reviewer findings (JSON; "raisedBy" = the lenses that raised it; copy it to "sources"):
${JSON.stringify(findings, null, 2)}
${previous.length ? `
Still-open findings from the previous review (JSON). Check each against the current code and return it in "findings" with "previousId" set to its id: verdict "real" if it is still there (update the location), "dismissed" with reasoning starting "Fixed in the new commits:" if it is gone, or with your reason if the code shows it was never real. Do not drop any of them.
${JSON.stringify(previous, null, 2)}
` : ''}
Reply with ONE JSON object and nothing else:
{"summary":"2-4 sentences on the PR overall","reviewBody":"overall PR comment, or empty","deviceRecommended":false,"deviceReason":"why, if recommended","findings":[{"title":"short summary","detail":"what is wrong and the fix","severity":"info|minor|major|critical","file":"path","line":1,"endLine":1,"verdict":"real|dismissed","needsDevice":false,"deviceCheck":"","tests":[],"confidence":0.0,"reasoning":"what you read in the code that decides it; never mention reviewers, lenses, the severity a reviewer suggested, merging or this review process","sources":["lens labels that raised it"],"comment":"the inline GitHub comment text (verdict real only)","previousId":"only for a previous finding"${ctx.discussionBlock ? ',"discussion":{"thread":"thread id, only when a thread already raises it","reply":"reply to post in that thread, or empty"}' : ''}}]}`;
}
