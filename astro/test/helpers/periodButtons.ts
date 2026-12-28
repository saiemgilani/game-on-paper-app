// Only the period controls on GameShotChart. The header also contains labelled buttons.
export function periodButtons(html: string): string[] {
    const controls = html.matchAll(/<div[^>]+role="group"[^>]+aria-label="[^"]*: period"[^>]*>([\s\S]*?)<\/div>/g);
    return [...controls].flatMap(([, group]) => [...group.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)]
        .map(([, label]) => label.replace(/<[^>]+>/g, '').trim()));
}
