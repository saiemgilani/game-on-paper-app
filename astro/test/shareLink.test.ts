import { expect, test, vi } from 'vitest';
import { shareLink } from '../src/utils/shareLink';

const link = 'https://gameonpaper.com/game/400869270?spoilers=off';

test('sharing the spoiler-free final and cancelling never modify the clipboard', async () => {
    const browser = { share: vi.fn(), clipboard: { writeText: vi.fn() } };
    expect(await shareLink(link, browser)).toBe('shared');
    expect(browser.share).toHaveBeenCalledWith({ url: link });
    vi.mocked(browser.share).mockRejectedValue(new DOMException('cancelled', 'AbortError'));
    expect(await shareLink(link, browser)).toBe('cancelled');
    expect(browser.clipboard.writeText).not.toHaveBeenCalled();
});

test('a denied share copies the selected variant or leaves the manual fallback available', async () => {
    expect(await shareLink(link, {})).toBe('manual');
    const writeText = vi.fn();
    const browser = { share: vi.fn().mockRejectedValue(new Error('denied')), clipboard: { writeText } };
    expect(await shareLink(link, browser)).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(link);
    writeText.mockRejectedValue(new Error('denied'));
    expect(await shareLink(link, browser)).toBe('manual');
});

test('a late native rejection after dismissal cannot trigger clipboard access', async () => {
    const controller = new AbortController();
    const writeText = vi.fn();
    const pending = shareLink(link, { share: async () => { throw new Error('denied'); }, clipboard: { writeText } }, controller.signal);
    controller.abort();
    expect(await pending).toBe('cancelled');
    expect(writeText).not.toHaveBeenCalled();
});

test('an already dismissed request never opens the native sheet', async () => {
    const browser = { share: vi.fn(), clipboard: { writeText: vi.fn() } };
    expect(await shareLink(link, browser, AbortSignal.abort())).toBe('cancelled');
    expect(browser.share).not.toHaveBeenCalled();
    expect(browser.clipboard.writeText).not.toHaveBeenCalled();
});

test('late completions never advertise a stale link after cancellation', async () => {
    for (const browser of [
        { share: async () => {} },
        { clipboard: { writeText: async () => {} } },
        { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    ]) {
        const controller = new AbortController();
        const pending = shareLink(link, browser, controller.signal);
        controller.abort();
        expect(await pending).toBe('cancelled');
    }
});
