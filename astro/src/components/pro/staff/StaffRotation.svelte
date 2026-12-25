<script lang="ts">
    // The staff workspace's rotation builder (/pro/mbb/staff and /pro/wbb/staff). Rendered on the server at the usual minutes, then the
    // reader's own, which live in the address (?min=). utils/staffReport.ts holds the arithmetic.
    import { onMount } from 'svelte';
    import { calculateNormCdf } from '../../../utils/misc';
    import { GAME_MINUTES, TEAM_MINUTES, decodePlan, encodePlan, planChange, planTotal, without, type Minutes } from '../../../utils/staffReport';
    import type { RotationData } from '../../../routes/basketball/staffWorkspace';

    let { data, team, opponent }: { data: RotationData; team: string; opponent: string | null } = $props();
    const players = $derived(data.players);
    // svelte-ignore state_referenced_locally
    let minutes = $state<Minutes>(decodePlan(data.players, null));
    let ready = $state(false);
    const left = $derived(TEAM_MINUTES - planTotal(players, minutes));
    const change = $derived(planChange(players, minutes, data.scale));
    const margin = $derived(data.base && data.base.margin + change);
    const plan = $derived(encodePlan(players, minutes));
    const signed = (v: number, digits = 1) => { const t = Math.abs(v).toFixed(digits); return Number(t) === 0 ? t : `${v > 0 ? '+' : '\u2212'}${t}`; };
    const by = (v: number) => (Math.abs(v) < 0.05 ? 'an even game' : `${v > 0 ? team : opponent} by ${Math.abs(v).toFixed(1)}`);
    const chance = (v: number) => `${Math.round(calculateNormCdf(v, 0, data.base!.sd) * 100)}%`;
    onMount(() => { minutes = decodePlan(players, new URLSearchParams(window.location.search).get('min')); ready = true; });
    function apply(next: Minutes) {
        minutes = next;
        const url = new URL(window.location.href);
        if (plan) url.searchParams.set('min', plan); else url.searchParams.delete('min');
        window.history.replaceState(window.history.state, '', url);
    }
    function set(id: string, input: HTMLInputElement) {
        const n = Math.round(Number(input.value));
        if (input.value !== '' && Number.isFinite(n)) apply({ ...minutes, [id]: Math.max(0, Math.min(GAME_MINUTES, n)) });
        input.value = String(minutes[id]);
    }
    const all = (key: 'usual' | 'recent') => apply(Object.fromEntries(players.map((p) => [p.id, p[key]])));
</script>

<div id="staff-rotation" data-ready={ready ? 'true' : undefined}>
    <!-- the page's pickers keep the plan: a new opponent or venue is asked about the same minutes -->
    <input type="hidden" form="staff-form" name="min" value={plan} disabled={!plan} />
    <div class="d-flex flex-wrap gap-2 mb-2 d-print-none">
        <button type="button" class="btn btn-sm btn-outline-secondary" disabled={!ready} onclick={() => all('usual')}>Usual minutes</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" disabled={!ready} onclick={() => all('recent')}>Last five games</button>
    </div>
    <div aria-live="polite" class="mb-2">
        {#if left !== 0}
            <p class="fs-5 mb-1" id="staff-left">{left > 0 ? `${left} ${left === 1 ? 'minute' : 'minutes'} left to give out` : `${-left} ${left === -1 ? 'minute' : 'minutes'} too many`}. A game has {TEAM_MINUTES}.</p>
        {:else}
            <p class="fs-5 mb-1" id="staff-change">This rotation is worth <strong>{signed(change)}</strong> points a game against the usual one.</p>
            {#if data.base && margin !== null && opponent}
                <p class="mb-1" id="staff-margin">Projection: {by(margin)}. {team} wins {chance(margin)} of the time. With the usual minutes: {by(data.base.margin)}, {chance(data.base.margin)}.</p>
            {/if}
        {/if}
    </div>
    <div class="table-responsive">
        <table class="table table-sm align-middle mb-0" id="staff-minutes">
            <thead><tr>
                <th scope="col" class="text-left">Player</th><th scope="col" class="text-center">Minutes</th><th scope="col" class="text-center">Usual</th>
                <th scope="col" class="text-center d-none d-md-table-cell">Last five</th><th scope="col" class="text-center"><abbr title="Box plus/minus: points per 100 possessions above an average Division I player">BPM</abbr></th>
                <th scope="col" class="d-print-none"><span class="visually-hidden">Rest of the game</span></th>
            </tr></thead>
            <tbody>
                {#each players as p (p.id)}
                    <tr>
                        <th scope="row" class="text-left fw-normal">{p.name}</th>
                        <td class="text-center"><input class="form-control form-control-sm text-center numeral mx-auto staff-min" type="number" inputmode="numeric" min="0" max={GAME_MINUTES} disabled={!ready} value={minutes[p.id]} aria-label={`Minutes for ${p.name}`} onchange={(e) => set(p.id, e.currentTarget)} /><span class="d-none d-print-inline numeral">{minutes[p.id]}</span></td>
                        <td class="text-center numeral">{p.usual}</td>
                        <td class="text-center numeral d-none d-md-table-cell">{p.recent}</td>
                        <td class="text-center numeral">{p.bpm === null ? '-' : `${signed(p.bpm)}${p.qualified ? '' : '*'}`}</td>
                        <td class="text-end d-print-none"><button type="button" class="btn btn-sm btn-outline-secondary" disabled={!ready || minutes[p.id] === 0} aria-label={`Take ${p.name} out`} onclick={() => apply(without(players, minutes, p.id))}>Out</button></td>
                    </tr>
                {/each}
            </tbody>
        </table>
    </div>
</div>

<style>
    .staff-min { width: 4.5rem; }
</style>
