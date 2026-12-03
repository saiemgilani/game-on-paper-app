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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = join(ROOT, 'src/data/admin-changelog.json');
// not GITHUB_REPOSITORY: under workflow_call that names the calling repo
const REPO = process.env.ADMIN_CHANGELOG_REPO || 'saiemgilani/game-on-paper-app';
const SINCE = process.env.ADMIN_CHANGELOG_SINCE || '2026-11-01';
// the SportsDataverse Discord server that holds #gop-inbox
const GUILD = '812826016744603658';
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
        for (const [id] of line.replace(/\S*discord(?:app)?\.com\/\S*/g, ' ').matchAll(SNOWFLAKE)) add('thread', id);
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
 * `files` is the REST pulls/{n}/files list (filename, patch).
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

/** True when the flags may be incomplete: the file list failed, or GitHub left out a source file's diff (too large). */
export function flagsPartial(files) {
    return files === null || files.some((f) => f.filename.startsWith('astro/src/') && !f.patch);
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
        flagsPartial: flagsPartial(files),
        feedback: refs.map((r) => ({ ...r, href: feedbackHref(r, feedbackTab) })),
    };
}

const QUERY = `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){
  pullRequests(states:MERGED,first:100,after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){
    pageInfo{hasNextPage endCursor} nodes{number title url body mergedAt updatedAt}}}}`;

const TIMEOUT = () => AbortSignal.timeout(30_000);
const headers = (token) => ({ authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'gop-admin-changelog' });

async function fetchMerged(token) {
    const [owner, name] = REPO.split('/');
    const out = [];
    for (let cursor = null; ;) {
        const res = await fetch('https://api.github.com/graphql', {
            method: 'POST', headers: headers(token),
            body: JSON.stringify({ query: QUERY, variables: { owner, name, cursor } }), signal: TIMEOUT(),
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

// ponytail: one REST listing per PR on every deploy (~200 calls for a month, 8 at a time); cache by PR number
// (merged PRs never change) if the window grows enough to matter
async function fetchFiles(token, number) {
    const files = [];
    for (let page = 1; ; page++) {
        const res = await fetch(`https://api.github.com/repos/${REPO}/pulls/${number}/files?per_page=100&page=${page}`, { headers: headers(token), signal: TIMEOUT() });
        if (!res.ok) throw new Error(`GitHub files #${number} ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const batch = await res.json();
        files.push(...batch.map((f) => ({ filename: f.filename, patch: f.patch })));
        if (batch.length < 100) return files;
    }
}

async function mapPool(items, n, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
    return out;
}

function token() {
    if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
}

async function main() {
    const flags = flagNames();
    const feedbackTab = hasFeedbackTab();
    const tok = token();
    const prs = (await fetchMerged(tok)).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
    // one PR's file list failing (rate limit, 5xx) marks that row's flags partial instead of leaving the page unbuilt
    const files = await mapPool(prs, 8, (p) => fetchFiles(tok, p.number).catch(() => fetchFiles(tok, p.number)).catch((e) => {
        console.warn(`flags unknown for #${p.number}: ${e.message}`);
        return null;
    }));
    const data = { generatedAt: new Date().toISOString(), since: SINCE, repo: REPO, feedbackTab, prs: prs.map((p, i) => toEntry(p, files[i], flags, feedbackTab)) };
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(data, null, 1)}\n`);
    console.log(`admin changelog: ${data.prs.length} PRs since ${SINCE}, ${data.prs.filter((p) => p.feedback.length).length} with feedback, feedbackTab=${feedbackTab} -> ${OUT}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((e) => { console.error(e); process.exit(1); });
}
