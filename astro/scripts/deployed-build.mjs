import { deployments } from './lib/live-publication.mjs';

const history = process.argv[2] === '--history';
const resolved = deployments(history ? 2 : 1);
if (history) console.log(JSON.stringify(resolved));
else {
    // A rerun keeps the same SHA and run ID. Its web job still invalidates
    // measurements from an earlier attempt, even during a push retry.
    const { build, attempt, completed } = resolved[0];
    console.log([build, attempt, completed].join(' '));
}
