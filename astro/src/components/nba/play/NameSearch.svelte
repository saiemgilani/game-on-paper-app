<script lang="ts">
    // Type part of a name, press the player: the mini games' guess box. utils/miniGames.ts findNames does the matching.
    import { findNames } from '../../../utils/miniGames';
    interface Props { id: string; label: string; names: readonly string[]; pick: (index: number) => void }
    const { id, label, names, pick }: Props = $props();
    let typed = $state('');
    const found = $derived(findNames(names, typed));
    function choose(i: number) { typed = ''; pick(i); }
</script>

<div class="name-search">
    <label class="form-label small mb-1" for={id}>{label}</label>
    <input {id} class="form-control" type="text" placeholder="Type a name" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={typed} onkeydown={(e) => { if (e.key === 'Enter' && found.length === 1) { e.preventDefault(); choose(found[0]); } }} />
    {#if found.length}
        <ul class="list-group mt-1">
            {#each found as i (i)}<li class="list-group-item p-0"><button type="button" class="found" onclick={() => choose(i)}>{names[i]}</button></li>{/each}
        </ul>
    {:else if typed.trim().length > 1}<p class="small text-muted mt-1 mb-0">No player matches that.</p>{/if}
</div>

<style>
    .name-search { max-width: 24rem; }
    .found { width: 100%; min-height: 2.75rem; padding: 0.25rem 0.75rem; border: 0; background: transparent; color: inherit; text-align: left; }
    .found:hover, .found:focus-visible { background: rgba(128, 128, 128, 0.18); }
</style>
