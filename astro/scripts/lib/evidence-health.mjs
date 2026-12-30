import { evidenceTime, validIndexedVerdict } from './evidence-verdict.mjs';
import { currentDeployment, mergePreviewIndex } from './evidence-coverage.mjs';

// Tested against CARD_MAX_AGE_MS in the admin vote gate (E10).
export const maxAge = 48 * 60 * 60 * 1000;
const production = 'production-preview';
const buildId = /^[a-f0-9]{40}-\d+$/;

function completeProduction(index, build) {
    if (!buildId.test(build) || index.method !== production || index.commit !== build.split('-')[0]) return false;
    const names = index.previewFlags;
    const flags = index.flags ?? {};
    return Array.isArray(names) && names.length > 0 && new Set(names).size === names.length && Object.keys(flags).length === names.length
        && names.every(name => flags[name]?.method === production && flags[name].commit === index.commit && validIndexedVerdict(flags[name]))
        && currentDeployment(index, build);
}

// Keep the age of the last full production measurement across partial and
// local writes. A superseded run never writes the staged index. A deploy
// during the push leaves the old build visible, and still fails the job.
export function publicationIndex(old, run, partial) {
    const next = partial ? mergePreviewIndex(old, run) : { ...run };
    const full = !partial && run.method === production;
    if (full) {
        const first = Object.values(run.flags)[0];
        const build = first?.servedVersions?.[first.routes?.[0]]?.[0];
        // A full matrix shares one start time. Never stamp a mixed run just
        // because every response happened to come from the same deployment.
        if (!completeProduction(run, build) || !Number.isFinite(evidenceTime(run.generated_at))
            || !Object.values(run.flags).every(card => card.generated_at === run.generated_at)) {
            throw new Error('Cannot stamp a mixed or unverified production measurement');
        }
        next.lastFullProduction = { build, generated_at: run.generated_at };
    } else {
        // Pre-marker indexes have no trustworthy build ID. Carry their
        // oldest timestamp forward as a baseline until a full publication.
        next.lastFullProduction = old.lastFullProduction ?? { generated_at: oldest(old) };
    }
    return next;
}

function oldest(index) {
    // A legacy local or mixed measurement cannot establish production age.
    // Old indexes may lack a usable top-level timestamp. Each card still needs one.
    const cards = Object.values(index.flags ?? {});
    if (index.method !== production || !cards.length ||
        !cards.every(card => card?.method === production && card.commit === index.commit)) return null;
    const times = cards.map(card => evidenceTime(card.generated_at));
    const generated = evidenceTime(index.generated_at);
    if (Number.isFinite(generated)) times.push(generated);
    const time = Math.min(...times);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// Health is separate from certification. The release check also needs
// matching manifests and an independently observed production app_version.
export function publicationHealth(index, latest, now = Date.now(), completed = 0) {
    const stamp = index.lastFullProduction;
    const measured = stamp ? stamp.generated_at : oldest(index);
    const then = evidenceTime(measured);
    const updated = evidenceTime(index.generated_at);
    const age = now - then;
    const stale = !Number.isFinite(age) || age < 0 || age > maxAge;
    // A partial write can replace a good card without moving the full marker.
    // Reject older, undated and future cards, including a prior attempt of this build.
    const build = buildId.test(stamp?.build ?? '') ? stamp.build : 'unverified';
    let reason = null;
    if (!Number.isFinite(age) || age < 0) reason = 'Invalid full measurement time';
    else if (age > maxAge) reason = 'Full measurement expired';
    else if (build === 'unverified') reason = 'No verified full production build';
    else if (build !== latest) reason = 'Full measurement covers a different deployment';
    else if (!(then >= completed)) reason = 'Full measurement predates this deployment attempt';
    else if (!(updated >= then && updated <= now)) reason = 'Index time outside the measurement window';
    else if (!completeProduction(index, latest)) reason = 'Incomplete or mixed production cards';
    else if (!Object.values(index.flags).every(card => {
        const measuredAt = evidenceTime(card.generated_at);
        return measuredAt >= then && measuredAt <= updated;
    })) reason = 'Card time outside the measurement window';
    const status = stale ? 'stale' : reason ? 'awaiting full production evidence' : 'matches latest deploy';
    const timestamp = Number.isFinite(then) ? new Date(then).toISOString() : 'unknown';
    // Never extend this deadline from a partial refresh or a superseded run.
    const expiresAt = Number.isFinite(age) && age >= 0 ? new Date(then + maxAge).toISOString() : null;
    return { status, stale, timestamp, build, reason, expiresAt };
}

// A successful process can retain an older index. A partial write can also
// preserve a current full marker. Keep the action and the freshness distinct.
export function publicationOutcome(result, job, report) {
    if (job !== 'success') return 'failed';
    if (report.stale) return 'stale';
    if (result === 'published full production evidence') {
        return report.status === 'matches latest deploy' ? 'published' : 'overtaken';
    }
    if (result.startsWith('published partial refresh (')) return 'partial';
    if (result === 'published local build') return 'local';
    if (result.startsWith('superseded ') || result === 'unverified production response') return 'retained';
    return result === 'no changes' ? 'unchanged' : 'unverified';
}
