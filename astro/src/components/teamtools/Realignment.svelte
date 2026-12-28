<script lang="ts">
    // The realignment island (/realignment, 'cfb-realignment'). The server renders the conferences as they are, so one cached page serves everyone;
    // the moves live in the address (?moves=), read once the page is up. utils/realignment.ts holds the arithmetic.
    import { onMount, type Snippet } from 'svelte';
    import { teamLogoSrc } from '../../utils/league';
    import { INDEPENDENT, MOST_MOVES, conferenceNames, decodeMoves, encodeMoves, keptRivalries, middleOf, moveTeam, nearestTown, onTheMap, realign, trip, type Moves, type RealignRivalry, type RealignTeam, type Towns } from '../../utils/realignment';
    import { onMap } from '../../utils/stadiums';

    interface Props { teams: RealignTeam[]; rivalries: RealignRivalry[]; /** the states' outline, drawn once on the server */ children?: Snippet }
    const { teams, rivalries, children }: Props = $props();
    let moves = $state<Moves>({});
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let href = $state('');
    let pick = $state('');
    let to = $state('');
    let mapped = $state('');
    const names = $derived(conferenceNames(teams));
    const leagues = $derived(realign(teams, moves));
    const moved = $derived(Object.keys(moves).map((id) => ({ team: teams.find((t) => t.id === id)!, to: moves[id], miles: trip(teams, moves, id) })));
    const rivals = $derived(keptRivalries(teams, moves, rivalries));
    const nameOf = (id: string) => teams.find((t) => t.id === id)!.name;
    const league = $derived(names.includes(mapped) ? mapped : names[0]);
    // the league on the map, and the members the moves took from it
    const dots = $derived.by(() => {
        const l = leagues.find((x) => x.name === league)!, stay = new Set(l.now.teams.map((t) => t.id));
        return [...l.was.teams.filter((t) => !stay.has(t.id)).map((team) => ({ team, gone: true, ...onMap(team.lat, team.lon) })), ...l.now.teams.map((team) => ({ team, gone: false, ...onMap(team.lat, team.lon) }))];
    });
    // independents share no league, so they have no middle
    const center = $derived(league === INDEPENDENT ? null : middleOf(leagues.find((x) => x.name === league)!.now.teams));
    const middle = $derived(center && onTheMap(center) ? onMap(center.lat, center.lon) : null);
    // about 50 kB that only this line needs, so it comes once the page is up
    let towns = $state.raw<Towns | null>(null);
    const near = $derived(center && middle && towns ? nearestTown(towns, center) : '');
    const label = (c: string) => (c === INDEPENDENT ? 'Independent' : c);
    const n = (v: number | null) => (v === null ? '-' : Math.round(v).toLocaleString('en-US'));
    const rate = (v: number | null) => (v === null ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`);
    const diff = (a: number | null, b: number | null) => { const d = a === null || b === null ? 0 : Math.round(a) - Math.round(b); return d ? ` (${d > 0 ? '+' : ''}${d.toLocaleString('en-US')})` : ''; };

    onMount(() => {
        moves = decodeMoves(teams, new URLSearchParams(window.location.search).get('moves'));
        mapped = Object.values(moves)[0] ?? '';
        href = window.location.href;
        ready = true;
        import('../../static/us-towns.json').then((m) => { towns = m.default as unknown as Towns; }, () => { /* the map stands without the town */ });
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
        <button type="button" class="btn btn-sm btn-outline-secondary" id="realign-move" disabled={!ready || !pick || !to || moved.length >= MOST_MOVES} onclick={() => { set(moveTeam(teams, moves, pick, to)); mapped = to; pick = ''; }}>Move</button>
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
                        <picture class={`team-logo-${m.team.id}`}>
                            <source media="screen and (prefers-color-scheme: dark)" srcset={teamLogoSrc('cfb', m.team.id, true, 64)} />
                            <img class="me-2" data-fallback="team" width="20" height="20" src={teamLogoSrc('cfb', m.team.id, false, 64)} alt="" />
                        </picture>{m.team.name}: {label(m.team.conference)} to {label(m.to)}{#if m.miles.was !== null && m.miles.now !== null}, {n(m.miles.was)} miles from its league on average before and {n(m.miles.now)} now{/if}.
                        <button type="button" class="btn btn-sm btn-link p-0 ms-1 align-baseline" onclick={() => set(moveTeam(teams, moves, m.team.id, m.team.conference))}>Undo</button>
                    </li>
                {/each}
            </ul>
            <ul class="list-unstyled" id="realign-rivalries">
                {#each [{ word: 'No longer a league game', list: rivals.lost }, { word: 'Now a league game', list: rivals.gained }] as side}
                    {#each side.list as r (r.title + r.a + r.b)}<li>{`${side.word}: ${r.title} (${nameOf(r.a)} and ${nameOf(r.b)})`}</li>{/each}
                {/each}
                {#if !rivals.lost.length && !rivals.gained.length}<li class="text-muted">No named rivalry starts or stops being a league game.</li>{/if}
            </ul>
        {/if}
    </div>
    <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
        <h2 class="fs-5 m-0">Map</h2>
        <select id="realign-map-league" class="form-select form-select-sm w-auto" aria-label="Conference on the map" disabled={!ready} value={league} onchange={(e) => { mapped = e.currentTarget.value; }}>
            {#each names as c}<option value={c}>{label(c)}</option>{/each}
        </select>
    </div>
    <div class="realign-map position-relative mx-auto mb-2" id="realign-map" role="img" aria-label={`Map of where the ${dots.filter((d) => !d.gone).length} ${label(league)} teams play. The table below lists them.`}>
        {@render children?.()}
        <svg viewBox="0 0 975 610" class="position-absolute top-0 start-0 w-100" aria-hidden="true">
            {#if middle}{#each dots.filter((d) => !d.gone) as d (d.team.id)}<line x1={middle.x.toFixed(1)} y1={middle.y.toFixed(1)} x2={d.x.toFixed(1)} y2={d.y.toFixed(1)} stroke="#0d6efd" stroke-opacity="0.5" stroke-width="2" />{/each}{/if}
        </svg>
        {#each dots as d (d.team.id)}
            <picture class={`team-logo-${d.team.id}`}>
                <source media="screen and (prefers-color-scheme: dark)" srcset={teamLogoSrc('cfb', d.team.id, true, 64)} />
                <img class={['realign-dot position-absolute', d.gone && 'realign-gone']}
                    style={`left: ${(d.x / 9.75).toFixed(2)}%; top: ${(d.y / 6.1).toFixed(2)}%`}
                    width="28" height="28" data-fallback="team" src={teamLogoSrc('cfb', d.team.id, false, 64)}
                    alt="" title={d.gone ? `${d.team.name}, moved away` : d.team.name} />
            </picture>
        {/each}
        {#if middle}<span id="realign-middle" class="realign-middle position-absolute rounded-circle bg-primary border border-2" style={`left: ${(middle.x / 9.75).toFixed(2)}%; top: ${(middle.y / 6.1).toFixed(2)}%`} title={near ? `The middle, near ${near}` : undefined}></span>{/if}
    </div>
    <p class="text-muted text-small text-center" id="realign-near">{near ? `The dot is the middle of these stadiums, near ${near}.` : center && !middle ? 'The middle of these stadiums is in the Pacific, off this map.' : '\u00a0'}</p>
    <h2 class="fs-5">Conferences</h2>
    <div class="table-responsive">
        <table class="table table-sm align-middle" id="realign-table">
            <thead><tr><th scope="col" class="text-left">Conference</th><th scope="col" class="text-center">Teams</th><th scope="col" class="text-center" title="Average miles between two members' stadiums, in a straight line">Miles apart</th><th scope="col" class="text-center" title="The members' average opponent-adjusted net EPA per play">Net EPA</th><th scope="col" class="text-center" title="Named rivalries and trophy games between two members">Rivalries</th><th scope="col" class="text-left">Members</th></tr></thead>
            <tbody>
                {#each leagues as l (l.name)}
                    <tr>
                        <td class="text-left text-nowrap">{label(l.name)}</td>
                        <td class="text-center text-nowrap numeral">{l.now.teams.length}{diff(l.now.teams.length, l.was.teams.length)}</td>
                        <td class="text-center text-nowrap numeral">{n(l.now.miles)}{diff(l.now.miles, l.was.miles)}</td>
                        <td class="text-center text-nowrap numeral">{rate(l.now.rating)}{l.now.rating !== null && l.was.rating !== null && rate(l.now.rating) !== rate(l.was.rating) ? ` (from ${rate(l.was.rating)})` : ''}</td>
                        <td class="text-center text-nowrap numeral">{l.name === INDEPENDENT ? '-' : `${rivals.now[l.name] ?? 0}${diff(rivals.now[l.name] ?? 0, rivals.was[l.name] ?? 0)}`}</td>
                        <td class="text-left realign-members">{#each l.now.teams as t, i (t.id)}{i ? ', ' : ''}<span class={moves[t.id] ? 'fw-bold' : ''}>{t.abbr}</span>{/each}</td>
                    </tr>
                {/each}
            </tbody>
        </table>
    </div>
</div>

<style>
    .realign-members { min-width: 16rem; }
    .realign-map { max-width: 800px; }
    .realign-dot, .realign-middle { transform: translate(-50%, -50%); }
    .realign-gone { opacity: 0.35; }
    .realign-middle { width: 14px; height: 14px; }
    @media (max-width: 575.98px) { .realign-dot { width: 20px; height: 20px; } }
</style>
