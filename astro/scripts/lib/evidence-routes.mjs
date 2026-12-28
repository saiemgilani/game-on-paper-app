// Evidence-route sanity for pr-evidence.yml: a PR that changes basketball code must
// shoot at least one basketball page. Nine basketball PRs (#438-#463) posted
// screenshots of the football default (/game/401856682, the PR template's prefill)
// because their `Evidence routes:` line was missing or pointed at football.
//
//   CHANGED="$(git diff --name-only HEAD^1 HEAD)" ROUTES="/nba /mbb" DEFAULT_ROUTES=/game/401856682 \
//     node scripts/lib/evidence-routes.mjs
//
// Exits 1 with the reason on stdout when the check fails; prints nothing otherwise.
import { pathToFileURL } from 'node:url';

const BASKETBALL_FILE = [
  /^astro\/src\/(basketball|nba|routes\/basketball|components\/nba)\//,
  /^astro\/src\/pages\/(nba|wnba|mbb|wbb)\//,
  /^astro\/src\/components\/routes\/(Basketball|Nba)[^/]*$/,
  // basketball-named reads and helpers (resources/bballScheduleContext.ts, utils/nbaCup.ts); shared ones stay unclassified
  /^astro\/src\/(resources|utils)\/(bball|nba|wnba|mbb|wbb)[A-Z][^/]*$/,
  /^astro\/public\/assets\/css\/nba\.css$/,
  /^python\/nba_game\.py$/,
];

/** A repo-relative path whose change shows on a basketball page. */
export const isBasketballFile = (f) => BASKETBALL_FILE.some((re) => re.test(f));

/** A route (path, optional query and #fragment, optional /preview prefix) served by a basketball page. */
export const isBasketballRoute = (r) => /^(\/preview)?\/(nba|wnba|mbb|wbb)(\/|\?|#|$)/.test(r);

/** Why a basketball route's page, now at `landedUrl`, is not this site's basketball page; null when it is (or the route is not basketball). */
export function landedOffBasketball(route, landedUrl, base) {
  if (!isBasketballRoute(route)) return null;
  const landed = new URL(landedUrl);
  if (landed.origin === new URL(base).origin && isBasketballRoute(landed.pathname + landed.search)) return null;
  return `a basketball route landed on ${landed.origin}${landed.pathname}, not this site's basketball page`;
}

/**
 * @param {{ files: string[], routes: string[], defaultRoutes: string[], steps?: string[] }} pr
 * @returns {string | null} why the evidence would not show the change, or null when it would
 */
export function checkEvidenceRoutes({ files, routes, defaultRoutes, steps = [] }) {
  // The totals are public, but the owner reviews this particular walkthrough locally.
  if (steps.includes('scripts/walkthroughs/cfb-portal-totals.mjs')) {
    return 'Run the CFB portal totals walkthrough locally. Remove it from the public Walkthrough steps line.';
  }
  const touched = files.filter(isBasketballFile);
  if (!touched.length || routes.some(isBasketballRoute)) return null;
  const sample = touched.slice(0, 3).join(', ') + (touched.length > 3 ? `, +${touched.length - 3} more` : '');
  const fellBack = routes.length > 0 && routes.every((r) => defaultRoutes.includes(r));
  return (fellBack
    ? `Evidence routes are the default football page (${routes.join(' ')}), but this PR changes basketball code (${sample}).`
    : `This PR changes basketball code (${sample}), but none of its evidence routes (${routes.join(' ') || 'none'}) is a basketball page.`)
    + ' Add an `Evidence routes: /nba/... /mbb/...` line to the PR description naming the basketball pages it changes, then re-run the job.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const words = (s) => (s ?? '').split(/\s+/).filter(Boolean);
  const reason = checkEvidenceRoutes({
    files: words(process.env.CHANGED),
    steps: (process.env.STEPS ?? '').split(','),
    routes: words(process.env.ROUTES),
    defaultRoutes: words(process.env.DEFAULT_ROUTES),
  });
  if (reason) {
    console.log(reason);
    process.exitCode = 1;
  }
}
