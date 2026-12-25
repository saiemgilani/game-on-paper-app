<script lang="ts">
    // A guess's facts as tiles: matching, close, or not, with an arrow to where the answer's number is.
    import type { Hint } from '../../utils/miniGames';
    interface Props { hints: Hint[]; /** who the arrow is about */ answer?: string }
    const { hints, answer = 'the mystery player' }: Props = $props();
    const GO = { higher: '▲', lower: '▼' };
</script>

<div class="tiles">
    {#each hints as h (h.label)}
        <div class={['tile', h.match]}>
            <span class="small">{h.label}</span>
            <span class="numeral fw-bold">{h.value}{#if h.go}<span aria-hidden="true">{' '}{GO[h.go]}</span>{/if}</span>
            <span class="visually-hidden">{h.match === 'yes' ? 'matches' : `${h.match === 'close' ? 'close' : 'not close'}${h.go ? `, ${answer} is ${h.go}` : ''}`}</span>
        </div>
    {/each}
</div>

<style>
    .tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.375rem; max-width: 40rem; }
    .tile { display: flex; flex-direction: column; align-items: center; padding: 0.25rem; border: 2px solid rgba(128, 128, 128, 0.4); border-radius: 0.25rem; }
    .yes { background: #146c43; border-color: #146c43; color: #fff; }
    .close { border: 2px dashed #b98900; }
    @media (min-width: 576px) { .tiles { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
</style>
