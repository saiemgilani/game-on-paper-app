<script lang="ts">
    import { describeSignature, renderShootingSignature, SIGNATURE_VIEWBOX, type ShootingSignatureData } from '../../../nba/charts/shootingSignature';
    import { LEAGUE, type Baseline } from '../../../nba/charts/theme';
    import type { Draw } from '../chartFrame';
    import ChartSvg from './ChartSvg.svelte';
    let { data, title, versus = LEAGUE }: { data: ShootingSignatureData; title: string; versus?: Baseline } = $props();
    // read every input here, not inside the closure: that is what makes the derived change and Svelte call the action's update
    const draw: Draw = $derived.by(() => {
        const d = data, v = versus;
        return (svg, width, animate) => renderShootingSignature(svg, d, { width, animate, versus: v });
    });
</script>

<ChartSvg {draw} viewBox={SIGNATURE_VIEWBOX} {title} desc={describeSignature(data, versus)} />
