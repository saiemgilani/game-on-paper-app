<script lang="ts">
    // The rank builder's island (/rankings/build, 'cfb-rank-builder'). The server renders the even weights, so one cached page serves everyone;
    // the reader's weights live in the address (?weights=), read once the page is up. utils/rankBuilder.ts holds the arithmetic.
    import { onMount } from 'svelte';
    import { cleanTextForTeam } from '../../utils/misc';
    import { teamLogoUrl } from '../../utils/league';
    import { EVEN, PARTS, PART_NAMES, bowlsRight, buildRanking, decodeWeights, encodeWeights, shared, type Part, type RankBoard, type Weights } from '../../utils/rankBuilder';

    interface Props { board: RankBoard; hrefs: Record<string, string>; abbrs: Record<string, string>; help: Record<Part, string> }
    const { board, hrefs, abbrs, help }: Props = $props();
    let weights = $state<Weights>({ ...EVEN });
    let ready = $state(false);
    let all = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let href = $state('');
    const ranking = $derived(buildRanking(board.teams, weights));
    const right = $derived(ranking ? bowlsRight(board, ranking) : 0);
    const poll = $derived(board.poll === 'cfp' ? 'CFP' : 'AP');
    const PRESETS: [string, Weights][] = [
        ['Even', EVEN], ['Results only', { results: 100, schedule: 0, efficiency: 0, margin: 0 }], ['Results and schedule', { results: 50, schedule: 50, efficiency: 0, margin: 0 }],
        ['Efficiency only', { results: 0, schedule: 0, efficiency: 100, margin: 0 }],
    ];
    const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`;

    onMount(() => {
        weights = decodeWeights(new URLSearchParams(window.location.search).get('weights'));
        href = window.location.href;
        ready = true;
    });
    function set(next: Weights) {
        weights = next;
        copied = 'no';
        const url = new URL(window.location.href);
        if (encodeWeights(next) === encodeWeights(EVEN)) url.searchParams.delete('weights'); else url.searchParams.set('weights', encodeWeights(next));
        window.history.replaceState(window.history.state, '', url);
        href = url.href;
    }
    async function copy() {
        try { await navigator.clipboard.writeText(href); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

<div id="rank-builder" data-ready={ready ? 'true' : undefined}>
    <div class="row g-3 mb-2">
        {#each PARTS as part}
            <div class="col-6 col-lg-3">
                <label class="form-label mb-0" for={`weight-${part}`}>{PART_NAMES[part]} <span class="numeral text-muted" id={`value-${part}`}>{weights[part]}</span></label>
                <input type="range" class="form-range" id={`weight-${part}`} min="0" max="100" step="5" value={weights[part]} disabled={!ready} aria-describedby={`help-${part}`}
                    oninput={(e) => set({ ...weights, [part]: Number(e.currentTarget.value) })} />
                <p class="text-muted text-small mb-0" id={`help-${part}`}>{help[part]}</p>
            </div>
        {/each}
    </div>
    <div class="d-flex flex-wrap gap-2 mb-3">
        {#each PRESETS as [label, preset]}
            <button type="button" class={['btn btn-sm btn-outline-secondary', encodeWeights(weights) === encodeWeights(preset) && 'active']} aria-pressed={encodeWeights(weights) === encodeWeights(preset)} disabled={!ready} onclick={() => set({ ...preset })}>{label}</button>
        {/each}
        <button type="button" class="btn btn-sm btn-outline-secondary" id="rank-copy" disabled={!ready} onclick={copy}>{copied === 'yes' ? 'Link copied' : 'Copy link'}</button>
    </div>
    {#if copied === 'failed'}<p class="small text-break mb-2">Copy this link: {href}</p>{/if}
    {#if ranking}
        <p id="rank-summary" aria-live="polite">
            {#if board.poll}Your top 25 shares {shared(ranking)} teams with the {poll} top 25.{/if}
            {#if board.bowls.length}{' '}Your order has the winner higher in {right} of {board.bowls.length} bowl and playoff games ({Math.round((100 * right) / board.bowls.length)}%).{/if}
        </p>
        <div class="table-responsive">
            <table class="table table-sm align-middle" id="rank-table">
                <thead>
                    <tr>
                        <th scope="col" class="text-center">Rank</th>
                        <th scope="col" class="text-left">Team</th>
                        <th scope="col" class="text-center">W-L</th>
                        {#if board.poll}<th scope="col" class="text-center" title={`Place in the last ${poll} ranking before the bowls`}>{poll}</th>{/if}
                        <th scope="col" class="text-center" title="The weighted average of the four parts, in standard deviations from the FBS average">Score</th>
                        {#each PARTS as part}<th scope="col" class="text-center d-none d-md-table-cell">{PART_NAMES[part]}</th>{/each}
                    </tr>
                </thead>
                <tbody>
                    {#each all ? ranking : ranking.slice(0, 25) as line (line.team.id)}
                        <tr>
                            <td class="text-center numeral">{line.rank}</td>
                            <td class="text-left text-nowrap"><a href={hrefs[line.team.id]}><img class={`team-logo-${line.team.id} me-2`} width="20" height="20" src={teamLogoUrl('cfb', line.team.id, false)} loading="lazy" alt="" /><span class="d-md-none">{abbrs[line.team.id]}</span><span class="d-none d-md-inline">{cleanTextForTeam(line.team.name, line.team.id)}</span></a></td>
                            <td class="text-center numeral">{line.team.wins}-{line.team.losses}</td>
                            {#if board.poll}<td class="text-center numeral">{line.team.poll ?? '-'}</td>{/if}
                            <td class="text-center numeral">{signed(line.score)}</td>
                            {#each PARTS as part}<td class="text-center numeral d-none d-md-table-cell">{signed(line.team.z[part])}</td>{/each}
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>
        <button type="button" class="btn btn-sm btn-outline-secondary mb-4" id="rank-all" disabled={!ready} aria-expanded={all} onclick={() => { all = !all; }}>{all ? 'Show the top 25' : `Show all ${ranking.length} teams`}</button>
    {:else}
        <p class="text-muted" id="rank-none" aria-live="polite">Give at least one part some weight to see a ranking.</p>
    {/if}
</div>
