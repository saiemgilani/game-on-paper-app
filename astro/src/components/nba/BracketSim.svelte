<script lang="ts">
    // The bracket simulator's island (/<mbb|wbb>/bracketology/pick, 'bball-bracket-picker'). The server renders it empty, so one cached page
    // serves everyone; the picks live in the address (?date= and ?picks=), read once the page is up. utils/bracketSim.ts holds the rules.
    import { onMount, untrack } from 'svelte';
    import { smallTeamLogo, type League } from '../../utils/league';
    import { oneIn, waitingOn } from '../../utils/bracketPick';
    import { choose, decode, encode, margin, merge, none, partsOf, picksChance, play, sidesOf, winChance, type SimBracket, type SimModel } from '../../utils/bracketSim';

    interface Props { league: League; day: string; bracket: SimBracket; model: SimModel }
    const { league, day, bracket, model }: Props = $props();
    const GAMES = $derived(bracket.games.length);
    const PARTS = $derived(partsOf(bracket));
    const roundOf = $derived(new Map(PARTS.flatMap((p) => p.rounds.flatMap((r) => r.games.map((g) => [g, r.label] as const)))));
    let picks = $state(untrack(() => none(bracket)));
    let sim = $state(untrack(() => none(bracket)));
    let part = $state(0);
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let href = $state('');
    const shown = $derived(merge(bracket, picks, sim));
    const made = $derived(picks.filter((p) => p !== null).length);
    const simulated = $derived(shown.some((w, g) => w !== null && picks[g] === null));
    const chance = $derived(picksChance(bracket, model, picks));
    const winner = $derived(shown[GAMES - 1]);
    const pct = (p: number) => (p > 0.99 ? '>99%' : p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`);

    onMount(() => {
        ({ picks, sim } = decode(bracket, new URLSearchParams(window.location.search).get('picks')));
        href = window.location.href;
        ready = true;
    });
    function set(nextPicks: typeof picks, nextSim: typeof sim) {
        picks = nextPicks;
        sim = nextSim;
        copied = 'no';
        const url = new URL(window.location.href);
        const all = merge(bracket, nextPicks, nextSim);
        if (all.some((w) => w !== null)) {
            url.searchParams.set('date', day); // the field changes daily: the link keeps this one
            url.searchParams.set('picks', encode(bracket, nextPicks, all));
        } else url.searchParams.delete('picks');
        window.history.replaceState(window.history.state, '', url);
        href = url.href;
    }
    async function copy() {
        const link = href;
        try { await navigator.clipboard.writeText(link); if (link === href) copied = 'yes'; } catch { copied = 'failed'; }
    }
    /** The favorite and by how much, once both teams are known. */
    function line(x: number, y: number): string {
        const by = Math.abs(margin(bracket, model, x, y)).toFixed(1);
        return by === '0.0' ? 'Even' : `${bracket.teams[margin(bracket, model, x, y) > 0 ? x : y].abbr} by ${by}`;
    }
</script>

<div id="bracket-sim" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" id="sim-run" disabled={!ready || made === GAMES} onclick={() => set(picks, play(bracket, model, picks, Math.random))}>{simulated ? 'Simulate again' : 'Simulate the rest'}</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="sim-favorites" disabled={!ready || made === GAMES} onclick={() => set(play(bracket, model, picks), none(bracket))}>Fill in the favorites</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="sim-clear" disabled={!ready || (made === 0 && !simulated)} onclick={() => set(none(bracket), none(bracket))}>Clear</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="sim-copy" disabled={!ready || (made === 0 && !simulated)} onclick={copy}>{copied === 'yes' ? 'Link copied' : 'Copy link'}</button>
    </div>
    {#if copied === 'failed'}<p class="small text-break mb-2" id="sim-link">Copy this link: {href}</p>{/if}
    <p class="mb-2" id="sim-summary" aria-live="polite">
        {#if winner !== null}{picks[GAMES - 1] === null ? 'In this simulation, ' : ''}{bracket.teams[winner].name} wins the title.{' '}{/if}
        {#if chance !== null}
            You picked {made} of {GAMES} games. The chance {made === 1 ? 'that pick is' : 'all of them are'} right is {oneIn(chance)}.
        {:else if winner === null}
            Pick a winner in any game, or simulate the whole bracket.
        {/if}
        {#if simulated && made > 0}<span class="text-muted">Your picks are in bold; the other shaded teams won in the simulation.</span>{/if}
    </p>
    <div class="d-flex flex-wrap gap-1 mb-3" role="group" aria-label="Part of the bracket">
        {#each PARTS as p, i (p.key)}
            <button type="button" class={['btn btn-sm', i === part ? 'btn-secondary' : 'btn-outline-secondary']} aria-pressed={i === part} disabled={!ready} onclick={() => { part = i; }}>{p.label}</button>
        {/each}
    </div>
    <div class="sim-part" style={`--sim-rounds: ${PARTS[part].rounds.length}`} data-part={PARTS[part].key} role="group" aria-label={`${PARTS[part].label}, yours to fill in`}>
        {#each PARTS[part].rounds as round (round.label)}
            <section>
                <h2 class="fs-6 text-md-center">{round.label}</h2>
                <div class="sim-games">
                    {#each round.games as game (game)}
                        {@const sides = sidesOf(bracket, shown, game)}
                        {@const both = sides[0] !== null && sides[1] !== null}
                        <div class="sim-game border" data-game={game}>
                            {#each sides as team, i}
                                {@const from = bracket.games[game][i]}
                                <button type="button" class={['sim-slot', team !== null && shown[game] === team && 'sim-won', team !== null && picks[game] === team && 'fw-bold', i === 1 && 'border-top']} disabled={!ready || team === null}
                                    aria-pressed={team === null ? undefined : shown[game] === team} onclick={() => set(choose(bracket, picks, game, team!), sim)}>
                                    {#if team !== null}
                                        {@const t = bracket.teams[team]}
                                        <span class="text-muted numeral sim-seed">{t.seed}</span>
                                        <img class={`team-logo-${t.id}`} width="20" height="20" loading="lazy" src={smallTeamLogo(league, t.id)} alt="" />
                                        <span class="sim-name text-truncate">{t.name}</span>
                                        <span class="numeral">{both ? pct(winChance(bracket, model, team, sides[1 - i]!)) : ''}</span>
                                    {:else if 'game' in from && from.game < bracket.opening}
                                        <span class="text-muted small text-truncate">{sidesOf(bracket, shown, from.game).map((x) => bracket.teams[x!].abbr).join(' or ')}</span>
                                    {:else if 'game' in from}
                                        <span class="text-muted small text-truncate">{waitingOn(sidesOf(bracket, shown, from.game).map((x) => (x === null ? null : bracket.teams[x].abbr)), roundOf.get(from.game)!)}</span>
                                    {/if}
                                </button>
                            {/each}
                            {#if both}<p class="sim-line border-top small text-muted m-0">{line(sides[0]!, sides[1]!)}</p>{/if}
                        </div>
                    {/each}
                </div>
            </section>
        {/each}
    </div>
</div>

<style>
    .sim-games { display: flex; flex-direction: column; gap: 0.5rem; }
    .sim-game { border-radius: 0.25rem; overflow: hidden; }
    .sim-slot { display: flex; align-items: center; gap: 0.5rem; width: 100%; min-height: 2.75rem; padding: 0.25rem 0.5rem; border: 0; background: transparent; color: inherit; text-align: left; }
    .sim-slot:not(:disabled):hover { background: rgba(128, 128, 128, 0.12); }
    .sim-won, .sim-won:not(:disabled):hover { background: rgba(128, 128, 128, 0.25); }
    .sim-seed { width: 1.25rem; text-align: center; }
    .sim-name { flex: 1 1 auto; min-width: 0; }
    .sim-line { padding: 0 0.5rem; text-align: right; }
    section + section { margin-top: 1rem; }
    @media (min-width: 768px) {
        .sim-part { display: grid; grid-template-columns: repeat(var(--sim-rounds), minmax(11rem, 1fr)); gap: 0.75rem; overflow-x: auto; padding-bottom: 0.5rem; }
        section { display: flex; flex-direction: column; }
        section + section { margin-top: 0; }
        .sim-games { flex: 1 1 auto; justify-content: space-around; }
        .sim-slot { min-height: 2.25rem; }
    }
</style>
