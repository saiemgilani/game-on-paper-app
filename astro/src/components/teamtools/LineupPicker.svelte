<script lang="ts">
    // The island behind the award ballot ('cfb-award-ballot') and the all-time roster ('cfb-all-time-roster'). The server renders it empty, so
    // one cached page serves everyone; the picks live in the address (?picks=), read once the page is up. utils/lineup.ts holds the rules.
    import { onMount } from 'svelte';
    import { teamLogoUrl } from '../../utils/league';
    import { decodeLineup, encodeLineup, fill, place, spots, type Candidate, type Lineup, type SlotGroup } from '../../utils/lineup';

    interface Props { groups: SlotGroup[]; options: Record<string, Candidate[]>; /** each spot shows the player's team, or the season he had */ show: 'team' | 'season'; noun: string }
    const { groups, options, show, noun }: Props = $props();
    const list = $derived(spots(groups));
    let lineup = $state<Lineup>([]);
    let ready = $state(false);
    let copied = $state<'no' | 'yes' | 'failed'>('no');
    let href = $state('');
    const made = $derived(lineup.filter(Boolean).length);
    const of = (group: SlotGroup, key: string | null) => (key ? options[group].find((c) => c.key === key) ?? null : null);
    const note = (c: Candidate) => (show === 'team' ? c.team.name : String(c.season));

    onMount(() => {
        lineup = decodeLineup(new URL(window.location.href).searchParams.get('picks'), list, options);
        href = window.location.href;
        ready = true;
    });
    function set(next: Lineup) {
        lineup = next;
        copied = 'no';
        const url = new URL(window.location.href);
        if (next.some(Boolean)) url.searchParams.set('picks', encodeLineup(next)); else url.searchParams.delete('picks');
        window.history.replaceState(window.history.state, '', url);
        href = url.href;
    }
    async function copy() {
        try { await navigator.clipboard.writeText(href); copied = 'yes'; } catch { copied = 'failed'; }
    }
</script>

<div id="lineup-picker" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-2 mb-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" id="lineup-fill" disabled={!ready || made === list.length} onclick={() => set(fill(lineup, list, options))}>Fill in the leaders</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="lineup-clear" disabled={!ready || made === 0} onclick={() => set(list.map(() => null))}>Clear</button>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="lineup-copy" disabled={!ready || made === 0} onclick={copy}>{copied === 'yes' ? 'Link copied' : 'Copy link'}</button>
    </div>
    {#if copied === 'failed'}<p class="small text-break mb-2">Copy this link: {href}</p>{/if}
    <p class="mb-2" id="lineup-count" aria-live="polite">{made} of {list.length} spots filled.</p>
    <table class="table table-sm align-middle" id="lineup-table">
        <thead><tr><th scope="col" class="text-left">Spot</th><th scope="col" class="text-left">{noun}</th><th scope="col" class="text-left d-none d-md-table-cell">{show === 'team' ? 'Team' : 'Season'}</th><th scope="col" class="text-left d-none d-md-table-cell">Line</th></tr></thead>
        <tbody>
            {#each list as spot (spot.index)}
                {@const chosen = of(spot.spec.group, lineup[spot.index] ?? null)}
                <tr>
                    <th scope="row" class="text-left fw-normal lineup-spot"><label for={`spot-${spot.index}`}>{spot.label}</label></th>
                    <td class="text-left">
                        <select id={`spot-${spot.index}`} class="form-select form-select-sm" disabled={!ready} value={lineup[spot.index] ?? ''} onchange={(e) => set(place(lineup, spot.index, e.currentTarget.value || null))}>
                            <option value="">Leaders by {spot.spec.by}</option>
                            {#each options[spot.spec.group] as c (c.key)}<option value={c.key}>{c.name} ({note(c)}): {c.line}</option>{/each}
                        </select>
                        {#if chosen}<span class="d-md-none text-muted text-small">{note(chosen)}, {chosen.line}</span>{/if}
                    </td>
                    <td class="text-left text-nowrap d-none d-md-table-cell">{#if chosen}{#if show === 'team'}<img class={`team-logo-${chosen.team.id} me-2`} width="20" height="20" src={teamLogoUrl('cfb', chosen.team.id, false)} alt="" />{/if}{note(chosen)}{/if}</td>
                    <td class="text-left d-none d-md-table-cell">{chosen?.line ?? ''}</td>
                </tr>
            {/each}
        </tbody>
    </table>
</div>

<style>
    .lineup-spot { width: 9.5rem; }
    select { max-width: 24rem; }
</style>
