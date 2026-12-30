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
