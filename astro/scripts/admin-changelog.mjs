// Admin changelog data: every merged PR since SINCE, newest first, with a short summary, the
// feature flags it names and the site-feedback items it answers. Runs at deploy time
// (.github/workflows/deploy.yml, before `npm run build`) and writes src/data/admin-changelog.json,
// which /admin/changelog reads at build time -- no GitHub call at request time. The file is
// gitignored: a build without it (local, PR previews) renders the page's "not generated" state.
//
//   GH_TOKEN=... node scripts/admin-changelog.mjs            (or a logged-in `gh`)
//
// Feedback convention (the PR template, CLAUDE.md): a PR body line `Feedback: <ref>[, <ref>...]`, where a ref is
// a #gop-inbox Discord thread id (or its discord.com/channels URL) or an intake id ACC-YYYY-NNNN.
// ACC ids and Discord thread URLs anywhere else in the body count too.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = join(ROOT, 'src/data/admin-changelog.json');
// not GITHUB_REPOSITORY: under workflow_call that names the calling repo
const REPO = process.env.ADMIN_CHANGELOG_REPO || 'saiemgilani/game-on-paper-app';
const SINCE = process.env.ADMIN_CHANGELOG_SINCE || '2026-11-01';
// the GameOnPaper Discord server that holds #gop-inbox (ClaudeCowork ledgers/gop-inbox/config.json guild_id)
const GUILD = '1575285163464728751';
// an intake id before the admin Feedback tab exists: the register (private repo, admins only)
const REGISTER_URL = 'https://github.com/saiemgilani/ClaudeCowork/blob/main/ledgers/link-intake/progress.md';

// ponytail: PRs merged before the Feedback: convention that answered a #gop-inbox post, matched by hand
// from the inbox state (ClaudeCowork ledgers/gop-inbox/state.json). New PRs carry the line instead.
export const BACKFILL = {
    535: ['1576794416125841479'], // Jack's bio for /about (issue #534)
    536: ['1577130990428491938'], // scoreboard full names (issue #533)
    537: ['1577157667561021612'], // fourth down near-ties (G19)
    538: ['1577158301593116794'], // Box Score to the top of column 2 (G20)
    554: ['1577317696507355168'], // metric-help "?" above the column title
    606: ['1577315760563429449'], // How they won it placement (G21)
};

const ACC = /\bACC-\d{4}-\d{4}\b/g;
const SNOWFLAKE = /\b\d{17,20}\b/g;
const DISCORD = /discord(?:app)?\.com\/channels\/\d+\/(\d{17,20})/g;
const FEEDBACK_LINE = /^[ \t>*_-]*feedback[*_]*[ \t]*:(.*)$/gim;

/** The feedback refs a PR body names, `Feedback:` lines first, deduplicated, in order. */
export function feedbackRefs(body) {
    const text = stripComments(body ?? '');
    const refs = [];
    const add = (kind, id) => { if (!refs.some((r) => r.id === id)) refs.push({ kind, id }); };
    for (const [, line] of text.matchAll(FEEDBACK_LINE)) {
        // a URL's guild id is a snowflake too: read thread ids out of URLs first, then drop the URLs
        for (const [, id] of line.matchAll(DISCORD)) add('thread', id);
        for (const [id] of line.replace(/(?:https?:\/\/)?(?:[\w-]+\.)*discord(?:app)?\.com\/[^\s,;]*/gi, ' ').matchAll(SNOWFLAKE)) add('thread', id);
        for (const [id] of line.matchAll(ACC)) add('acc', id);
    }
    for (const [, id] of text.matchAll(DISCORD)) add('thread', id);
    for (const [id] of text.matchAll(ACC)) add('acc', id);
    return refs;
}

/** Where a ref links: the admin Feedback tab once it exists, else the Discord thread (or the register for an ACC id). */
export function feedbackHref(ref, feedbackTab) {
    if (feedbackTab) return `/admin?tab=feedback#${ref.id}`;
    return ref.kind === 'thread' ? `https://discord.com/channels/${GUILD}/${ref.id}` : REGISTER_URL;
}

const FLAG_ENTRY = /^[+-]\s*['"]([a-z0-9-]+)['"]\s*:\s*'(?:off|preview|on)'/gm;

const FLAG_CALL = /isFeature(?:Enabled|Public)|flagOverrides|[?&]flags=/;

/**
 * Flags a PR touched: a flag name quoted ('x', "x" or `x`) on a line it added or removed in the site source
 * (astro/src; tests live in astro/test), plus any FLAGS entry it added, changed or deleted in
 * utils/features.ts -- so a retired flag still shows on the PR that removed it. A one-word name ('nfl', 'pro',
 * 'coaches') is also a league slug or a plain string, so it counts only on a line that reads a flag.
 * `files` is the merge commit's diff split by file (splitDiff: filename, patch).
 */
export function flagsTouched(files, flagNames) {
    const known = new Set(flagNames);
    const found = new Set();
    for (const f of files) {
        if (!f.filename.startsWith('astro/src/') || !f.patch) continue;
        if (f.filename === 'astro/src/utils/features.ts') for (const [, name] of f.patch.matchAll(FLAG_ENTRY)) found.add(name);
        for (const line of f.patch.split('\n')) {
            if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line)) continue;
            const flagLine = FLAG_CALL.test(line);
            for (const [, name] of line.matchAll(/[`'"]([a-z0-9]+(?:-[a-z0-9]+)*)[`'"]/g)) {
                if (known.has(name) && (name.includes('-') || flagLine)) found.add(name);
            }
        }
    }
    return [...found].sort();
}

/** The first paragraph of the body's Summary (or What) section, else of the body, as plain text, at most `max` chars. */
export function summarize(body, max = 320) {
    const text = stripComments(body ?? '').replace(/\r/g, '');
    const section = text.match(/^#{1,3}\s*(?:summary|what)\b[^\n]*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/im)?.[1]
        ?? text.replace(/^#{1,6}\s.*$/gm, '');
    const para = section.trim().split(/\n\s*\n/)[0] ?? '';
    const plain = para
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
        .replace(/`/g, '')
        .replace(/(^|\s)[*_]+|[*_]+(?=[\s.,;:!?)]|$)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    if (plain.length <= max) return plain;
    const cut = plain.slice(0, max);
    return `${cut.slice(0, cut.lastIndexOf(' ') > max * 0.6 ? cut.lastIndexOf(' ') : max).replace(/[,;:.\s]+$/, '')}…`;
}

function stripComments(s) { return s.replace(/<!--[\s\S]*?-->/g, ''); }

/** The flag names in utils/features.ts FLAGS. */
export function flagNames(src = readFileSync(join(ROOT, 'src/utils/features.ts'), 'utf8')) {
    return [...src.matchAll(/^\s*['"]([a-z0-9-]+)['"]\s*:\s*'(?:off|preview|on)'/gm)].map((m) => m[1]);
}

/** True once /admin has the Feedback tab another change adds (a `data-t="feedback"` button). */
export function hasFeedbackTab(src = readFileSync(join(ROOT, 'src/pages/admin/index.astro'), 'utf8')) {
    return src.includes('data-t="feedback"');
}

/** One changelog entry from a GitHub PR node. */
export function toEntry(pr, files, flags, feedbackTab) {
    const refs = feedbackRefs(pr.body);
    for (const id of BACKFILL[pr.number] ?? []) if (!refs.some((r) => r.id === id)) refs.push({ kind: 'thread', id });
    return {
        number: pr.number,
        title: pr.title,
        url: pr.url,
        mergedAt: pr.mergedAt,
        summary: summarize(pr.body),
        flags: flagsTouched(files ?? [], flags),
        flagsPartial: files === null, // the merge commit's diff could not be read
        feedback: refs.map((r) => ({ ...r, href: feedbackHref(r, feedbackTab) })),
    };
}

/** Each PR once (an edit during paging can move one across the cursor), newest merge first. */
export function newestFirst(prs) {
    return [...new Map(prs.map((p) => [p.number, p])).values()].sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
}

const QUERY = `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){
  pullRequests(states:MERGED,baseRefName:"main",first:100,after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){
    pageInfo{hasNextPage endCursor} nodes{number title url body mergedAt updatedAt mergeCommit{oid}}}}}`;

async function fetchMerged(token) {
    const [owner, name] = REPO.split('/');
    const out = [];
    for (let cursor = null; ;) {
        const res = await fetch('https://api.github.com/graphql', {
            method: 'POST',
            headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'gop-admin-changelog' },
            body: JSON.stringify({ query: QUERY, variables: { owner, name, cursor } }), signal: AbortSignal.timeout(30_000),
        });
        const json = await res.json();
        if (!res.ok || json.errors) throw new Error(`GitHub GraphQL ${res.status}: ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
        const { nodes, pageInfo } = json.data.repository.pullRequests;
        out.push(...nodes.filter((n) => n.mergedAt >= SINCE));
        // ordered by updatedAt, which is never before mergedAt: once a page reaches back past SINCE, every later PR merged before it
        if (!pageInfo.hasNextPage || !nodes.length || nodes.at(-1).updatedAt < SINCE) return out;
        cursor = pageInfo.endCursor;
    }
}

// Flags come from this checkout's git history, not GitHub's per-PR file listing: one REST call per PR on every
// deploy (~200 for a month) would spend a fifth of GITHUB_TOKEN's 1,000/hour repo budget, and GitHub leaves
// large diffs out. The deploy checkout is shallow, so deepen it back past SINCE first.
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'pipe'] });

function deepen() {
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'true') return;
    const since = new Date(Date.parse(SINCE) - 14 * 864e5).toISOString().slice(0, 10);
    // main, not HEAD's sha: a local branch's HEAD may not be on the remote, and HEAD's history on main is deepened either way
    git('fetch', '--quiet', `--shallow-since=${since}`, 'origin', 'main');
}

/** `git diff` output as the {filename, patch} list flagsTouched reads. */
export function splitDiff(text) {
    return text.split(/^diff --git /m).slice(1).map((chunk) => ({
        filename: chunk.slice(0, chunk.indexOf('\n')).split(' b/').pop(),
        patch: chunk.includes('\n@@') ? chunk.slice(chunk.indexOf('\n@@') + 1) : '', // a binary or pure rename has no hunks
    }));
}

function gitFiles(oid) {
    try { return splitDiff(git('diff', '--unified=0', '--no-color', '--no-ext-diff', `${oid}^1`, oid, '--', ':(top)astro/src')); } catch (e) {
        console.warn(`flags unknown for ${oid}: ${e.message.split('\n')[0]}`);
        return null;
    }
}

function token() {
    if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
}

async function main() {
    const flags = flagNames();
    const feedbackTab = hasFeedbackTab();
    deepen();
    const merged = newestFirst(await fetchMerged(token()));
    // only PRs whose merge commit is in this checkout's history: one merged after this deploy's commit is not on
    // the site yet, and the next deploy lists it
    const history = new Set(git('rev-list', 'HEAD').split('\n'));
    const prs = merged.filter((p) => history.has(p.mergeCommit?.oid));
    const data = { generatedAt: new Date().toISOString(), since: SINCE, repo: REPO, feedbackTab, prs: prs.map((p) => toEntry(p, gitFiles(p.mergeCommit.oid), flags, feedbackTab)) };
    // write then rename: a run killed mid-write must leave no file (the "not generated" note), never half a JSON the build cannot parse
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(`${OUT}.tmp`, `${JSON.stringify(data, null, 1)}\n`);
    renameSync(`${OUT}.tmp`, OUT);
    console.log(`admin changelog: ${data.prs.length} PRs since ${SINCE} (${merged.length - prs.length} not in this checkout), ${data.prs.filter((p) => p.feedback.length).length} with feedback, feedbackTab=${feedbackTab} -> ${OUT}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((e) => { console.error(e); process.exit(1); });
}
