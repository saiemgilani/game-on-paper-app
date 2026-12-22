import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import GameStory from '../src/components/GameStory.astro';
import { isFeatureEnabled } from '../src/utils/features';
import { storyView, visibleStory, type GameStory as Story } from '../src/utils/gameStory';

// The panel as a reader sees it, on the real college overtime game the unit tests use (401628333)
const cfb: Story = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'game-story-cfb-401628333.json'), 'utf8'));
const abbr = { [String(cfb.summary.winner_team_id)]: 'VAN', [String(cfb.summary.loser_team_id)]: 'VT' };

async function render(story: Story): Promise<string> {
    const container = await AstroContainer.create();
    return container.renderToString(GameStory, {
        props: { view: storyView(story, true)!, abbr, homeId: story.summary.home_team_id, awayId: story.summary.away_team_id },
    });
}

describe('GameStory panel', () => {
    it('names the side the biggest swing moved toward, in points, with the edge unit spelled out', async () => {
        const html = await render(cfb);
        expect(html).toContain('win probability 29 points toward VT');
        expect(html).not.toMatch(/-?\d+% win probability/);
        expect(html).toContain('VAN edge (exp. pts)');
        expect(html).toContain('need not add up to the final margin');
    });

    it('says no play swung it when the biggest swing is under 3 points', async () => {
        const html = await render({ ...cfb, moment: { ...cfb.moment!, wpa: 0.02, winner_wpa: 0.02 } });
        expect(html).toContain('none; no play moved the win probability 3 points');
        expect(html).not.toContain(cfb.moment!.text!);
    });

    it('notes a partial play-by-play (UAB 31, Florida Atlantic 32, 2010: the plays stop in Q3), and nothing on a whole game', async () => {
        const partial: Story = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'game-story-cfb-partial-302450005.json'), 'utf8'));
        const viewer = (story: Story, preview: boolean) =>
            visibleStory(storyView(story, true), isFeatureEnabled('game-story-partial', preview ? { preview: true } : {}));
        expect(viewer(partial, false)).toBeNull();
        expect(viewer(partial, true)?.partial).toBe(true);
        expect(viewer(cfb, false)?.partial).toBe(false);
        expect(viewer(cfb, true)).toEqual(viewer(cfb, false));
        const html = await render(partial);
        expect(html).toContain('data-story-partial');
        expect(html).toContain(
            'The play-by-play for this game is incomplete (it stops in Q3): the final score is from the schedule, and the edges, swing, runs and performers cover only the plays recorded.',
        );
        expect(await render(cfb)).not.toContain('data-story-partial');
    });

    it('prints the cleaned feed text', async () => {
        const text = '(13:01) Shotgun #3 C.LaCrue pass intercepted by #5 D.Lee Jr. at EIU47 (#6 D.Smith), clock 13:01';
        const html = await render({ ...cfb, moment: { ...cfb.moment!, text } });
        expect(html).toContain('C.LaCrue pass intercepted by D.Lee Jr. at EIU47 (D.Smith)');
        expect(html).not.toContain('Shotgun');
    });
});
