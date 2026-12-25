<script lang="ts">
    // The stay-or-go calculator's island (/stay-or-go, 'cfb-stay-or-go'). Rendered on the server with the starting picks, then the reader's
    // own, which live in the address (?picks=). The college offer stays in the page: it is a person's pay, so it goes in no address and
    // no request. utils/stayOrGo.ts holds the arithmetic.
    import { onMount } from 'svelte';
    import { LAST_PICK, START, compare, decodeChoice, encodeChoice, money, outcomeAt, parseOffer, percent, type Outcome, type PickPay, type StayChoice } from '../../utils/stayOrGo';

    let { pay, outcomes }: { pay: PickPay[]; outcomes: Outcome[] } = $props();
    let choice = $state<StayChoice>({ ...START });
    let offerText = $state('');
    let ready = $state(false);
    const c = $derived(compare(pay, choice));
    const offer = $derived(parseOffer(offerText));
    const lead = $derived(offer === null ? null : offer - c.even);
    const odds = $derived([outcomeAt(outcomes, choice.now), outcomeAt(outcomes, choice.later)]);
    const share = (o: Outcome | null, key: 'fourthYear' | 'fifthYear' | 'goodDeal' | 'bigDeal') => (o ? percent(o[key]) : '');
    onMount(() => { choice = decodeChoice(new URLSearchParams(window.location.search).get('picks')); ready = true; });
    function set(key: keyof StayChoice, input: HTMLInputElement) {
        const n = Math.round(Number(input.value));
        if (input.value !== '' && Number.isFinite(n)) choice = { ...choice, [key]: Math.max(1, Math.min(LAST_PICK, n)) };
        input.value = String(choice[key]);
        const url = new URL(window.location.href);
        url.searchParams.set('picks', encodeChoice(choice));
        window.history.replaceState(window.history.state, '', url);
    }
</script>

<div id="stay-or-go" data-ready={ready ? 'true' : undefined}>
    <div class="d-flex flex-wrap gap-3 align-items-end mb-3">
        <label class="form-label mb-0">Pick if he enters now
            <input class="form-control form-control-sm" type="number" inputmode="numeric" min="1" max={LAST_PICK} id="stay-now" disabled={!ready} value={choice.now} onchange={(e) => set('now', e.currentTarget)} /></label>
        <label class="form-label mb-0">Pick if he waits a year
            <input class="form-control form-control-sm" type="number" inputmode="numeric" min="1" max={LAST_PICK} id="stay-later" disabled={!ready} value={choice.later} onchange={(e) => set('later', e.currentTarget)} /></label>
        <label class="form-label mb-0">College offer for the year (optional)
            <input class="form-control form-control-sm" type="text" autocomplete="off" placeholder="$1,000,000" id="stay-offer" disabled={!ready} bind:value={offerText} aria-invalid={offerText.trim() !== '' && offer === null} aria-describedby="stay-offer-note" /></label>
    </div>
    <p class="text-muted text-small" id="stay-offer-note">{offerText.trim() !== '' && offer === null ? 'Type an amount, such as $1,000,000, 1.5M or 750k.' : 'The offer stays in your browser.'}</p>
    <div aria-live="polite">
        <p class="fs-5 mb-1" id="stay-answer">
            {#if c.even > 0}To make up for waiting, college would have to pay him <strong>{money(c.even)}</strong>.
            {:else}<strong>Waiting pays more</strong> even with no college pay, by {money(c.even)}, if he goes at pick {choice.later}.{/if}
        </p>
        {#if lead !== null && offer !== null}
            <p class="mb-1" id="stay-verdict">With {money(offer)} from college, {Math.abs(lead) < 0.0025 ? 'the two come out even' : `${lead > 0 ? 'staying' : 'entering now'} comes out ${money(lead)} ahead`} over four seasons.</p>
        {/if}
    </div>
    <div class="table-responsive mt-3">
        <table class="table table-sm align-middle w-auto" id="stay-compare">
            <thead><tr><th scope="col" class="text-left"><span class="visually-hidden">Measure</span></th><th scope="col" class="text-end">Enter now, pick {choice.now}</th><th scope="col" class="text-end">Wait, pick {choice.later}</th></tr></thead>
            <tbody>
                <tr><th scope="row" class="text-left fw-normal">Next season's pay</th><td class="text-end numeral text-nowrap">{money(c.go.first)}</td><td class="text-end numeral text-nowrap">{offer === null ? 'College offer' : money(offer)}</td></tr>
                <tr><th scope="row" class="text-left fw-normal">Four seasons' pay</th><td class="text-end numeral text-nowrap">{money(c.goPay)}</td><td class="text-end numeral text-nowrap">{offer === null ? `${money(c.stayPay)} + offer` : money(c.stayPay + offer)}</td></tr>
                <tr><th scope="row" class="text-left fw-normal">Rookie contract</th><td class="text-end numeral text-nowrap">{money(c.go.total)}</td><td class="text-end numeral text-nowrap">{money(c.stay.total)}</td></tr>
                <tr><th scope="row" class="text-left fw-normal">Guaranteed</th><td class="text-end numeral text-nowrap">{money(c.go.guaranteed)}</td><td class="text-end numeral text-nowrap">{money(c.stay.guaranteed)}</td></tr>
                <tr><th scope="row" class="text-left fw-normal">Players still with a team in year 5</th>{#each odds as o}<td class="text-end numeral">{share(o, 'fifthYear')}</td>{/each}</tr>
                <tr><th scope="row" class="text-left fw-normal">Players with a later deal of $10M+ a year</th>{#each odds as o}<td class="text-end numeral">{share(o, 'goodDeal')}</td>{/each}</tr>
            </tbody>
        </table>
    </div>
</div>
