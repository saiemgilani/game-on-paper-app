<script lang="ts">
    // The realignment island (/realignment, 'cfb-realignment'). The server renders the conferences as they are, so one cached page serves everyone;
    // the moves live in the address (?moves=), read once the page is up. utils/realignment.ts holds the arithmetic.
    import { onMount } from 'svelte';
    import { teamLogoUrl } from '../../utils/league';
    import { INDEPENDENT, MOST_MOVES, conferenceNames, decodeMoves, encodeMoves, moveTeam, realign, trip, type Moves, type RealignTeam } from '../../utils/realignment';

    interface Props { teams: RealignTeam[] }
    const { teams }: Props = $props();
    let moves = $state<Moves>({});
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let href = $state('');
    let pick = $state('');
    let to = $state('');
    const names = $derived(conferenceNames(teams));
    const leagues = $derived(realign(teams, moves));
    const moved = $derived(Object.keys(moves).map((id) => ({ team: teams.find((t) => t.id === id)!, to: moves[id], miles: trip(teams, moves, id) })));
    const label = (c: string) => (c === INDEPENDENT ? 'Independent' : c);
    const n = (v: number | null) => (v === null ? '-' : Math.round(v).toLocaleString('en-US'));
    const rate = (v: number | null) => (v === null ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`);
    const diff = (a: number | null, b: number | null) => { const d = a === null || b === null ? 0 : Math.round(a) - Math.round(b); return d ? ` (${d > 0 ? '+' : ''}${d.toLocaleString('en-US')})` : ''; };

    onMount(() => {
        moves = decodeMoves(teams, new URLSearchParams(window.location.search).get('moves'));
        href = window.location.href;
        ready = true;
    });
    function set(next: Moves) {
        moves = next;
        copied = 'no';
        const url = new URL(window.location.href);
        if (Object.keys(next).length) url.searchParams.set('moves', encodeMoves(teams, next)); else url.searchParams.delete('moves');
        window.history.replaceState(window.history.state, '', url);
        href = url.href;
    }
    async function copy() {
        try { await navigator.clipboard.writeText(href); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

<div id="realign" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-3">
        <select id="realign-team" class="form-select form-select-sm w-auto" aria-label="Team to move" disabled={!ready} bind:value={pick}>
            <option value="">Team to move</option>
            {#each teams as t (t.id)}<option value={t.id}>{t.name} ({label(moves[t.id] ?? t.conference)})</option>{/each}
        </select>
        <select id="realign-to" class="form-select form-select-sm w-auto" aria-label="New conference" disabled={!ready} bind:value={to}>
            <option value="">New conference</option>
            {#each names as c}<option value={c}>{label(c)}</option>{/each}
        </select>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="realign-move" disabled={!ready || !pick || !to || moved.length >= MOST_MOVES} onclick={() => { set(moveTeam(teams, moves, pick, to)); pick = ''; }}>Move</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="realign-clear" disabled={!ready || !moved.length} onclick={() => set({})}>Undo all</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="realign-copy" disabled={!ready || !moved.length} onclick={copy}>{copied === 'yes' ? 'Link copied' : 'Copy link'}</button>
    </div>
    {#if copied === 'failed'}<p class="small text-break mb-2">Copy this link: {href}</p>{/if}
    <div aria-live="polite">
        {#if moved.length}
            <h2 class="fs-5">Moves</h2>
            <ul class="list-unstyled" id="realign-moves">
                {#each moved as m (m.team.id)}
                    <li class="mb-1">
                        <img class={`team-logo-${m.team.id} me-2`} width="20" height="20" src={teamLogoUrl('cfb', m.team.id, false)} alt="" />{m.team.name}: {label(m.team.conference)} to {label(m.to)}{#if m.miles.was !== null && m.miles.now !== null}, {n(m.miles.was)} miles from its league on average before and {n(m.miles.now)} now{/if}.
                        <button type="button" class="btn btn-sm btn-link p-0 ms-1 align-baseline" onclick={() => set(moveTeam(teams, moves, m.team.id, m.team.conference))}>Undo</button>
                    </li>
                {/each}
            </ul>
        {/if}
    </div>
    <h2 class="fs-5">Conferences</h2>
    <div class="table-responsive">
        <table class="table table-sm align-middle" id="realign-table">
            <thead><tr><th scope="col" class="text-left">Conference</th><th scope="col" class="text-center">Teams</th><th scope="col" class="text-center" title="Average miles between two members' stadiums, in a straight line">Miles apart</th><th scope="col" class="text-center" title="The members' average opponent-adjusted net EPA per play">Net EPA</th><th scope="col" class="text-left">Members</th></tr></thead>
            <tbody>
                {#each leagues as l (l.name)}
                    <tr>
                        <td class="text-left text-nowrap">{label(l.name)}</td>
                        <td class="text-center text-nowrap numeral">{l.now.teams.length}{diff(l.now.teams.length, l.was.teams.length)}</td>
                        <td class="text-center text-nowrap numeral">{n(l.now.miles)}{diff(l.now.miles, l.was.miles)}</td>
                        <td class="text-center text-nowrap numeral">{rate(l.now.rating)}{l.now.rating !== null && l.was.rating !== null && rate(l.now.rating) !== rate(l.was.rating) ? ` (from ${rate(l.was.rating)})` : ''}</td>
                        <td class="text-left realign-members">{#each l.now.teams as t, i (t.id)}{i ? ', ' : ''}<span class={moves[t.id] ? 'fw-bold' : ''}>{t.abbr}</span>{/each}</td>
                    </tr>
                {/each}
            </tbody>
        </table>
    </div>
</div>

<style>
    .realign-members { min-width: 16rem; }
</style>
