<script lang="ts">
    // Type part of a name, press the player: the guess box of the mini games and the draft board's search. utils/miniGames.ts findNames does
    // the matching.
    import { foldText } from '../../../nba/format';
    import { findNames } from '../../../utils/miniGames';
    interface Props {
        id: string;
        label: string;
        names: readonly string[];
        pick: (index: number) => void;
        /** a word after each name, such as the team */
        notes?: readonly string[];
        disabled?: boolean;
        /** takes the typed words themselves, offered when no name found is exactly that */
        other?: (typed: string) => void;
    }
    const { id, label, names, pick, notes, disabled = false, other }: Props = $props();
    let typed = $state('');
    const found = $derived(findNames(names, typed));
    const words = $derived(typed.replace(/\s+/g, ' ').trim());
    const asTyped = $derived(other && words.length > 1 && !found.some((i) => foldText(names[i]) === foldText(words)));
    function choose(i: number) { typed = ''; pick(i); }
    function chooseOther() { const name = words; typed = ''; other?.(name); }
</script>

<div class="name-search">
    <label class="form-label small mb-1" for={id}>{label}</label>
    <input {id} class="form-control" type="text" placeholder="Type a name" autocomplete="off" autocapitalize="off" spellcheck="false" {disabled} bind:value={typed} onkeydown={(e) => { if (e.key === 'Enter' && found.length === 1) { e.preventDefault(); choose(found[0]); } }} />
    {#if found.length || asTyped}
        <ul class="list-group mt-1">
            {#each found as i (i)}<li class="list-group-item p-0"><button type="button" class="found" onclick={() => choose(i)}>{names[i]}{#if notes?.[i]}{' '}<span class="text-muted">{notes[i]}</span>{/if}</button></li>{/each}
            {#if asTyped}<li class="list-group-item p-0"><button type="button" class="found other" onclick={chooseOther}>Add “{words}” as typed</button></li>{/if}
        </ul>
    {:else if words.length > 1}<p class="small text-muted mt-1 mb-0">No player matches that.</p>{/if}
</div>

<style>
    .name-search { max-width: 24rem; }
    .list-group-item { color: inherit; }
    .found { width: 100%; min-height: 2.75rem; padding: 0.25rem 0.75rem; border: 0; background: transparent; color: inherit; text-align: left; }
    .found:hover, .found:focus-visible { background: rgba(128, 128, 128, 0.18); }
</style>
