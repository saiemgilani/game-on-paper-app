// The admin changelog's data (/admin/changelog), written at deploy time by scripts/admin-changelog.mjs.
// The file is gitignored, so a glob (empty when it is missing) instead of an import that would fail the build.

export interface FeedbackRef { kind: 'thread' | 'acc'; id: string; href: string }
export interface ChangelogPr {
    number: number; title: string; url: string; mergedAt: string; summary: string; flags: string[]; flagsPartial?: boolean; feedback: FeedbackRef[];
}
export interface AdminChangelog { generatedAt: string; since: string; repo: string; feedbackTab: boolean; prs: ChangelogPr[] }

const files = import.meta.glob<AdminChangelog>('../data/admin-changelog.json', { eager: true, import: 'default' });

export function loadAdminChangelog(): AdminChangelog | null {
    return Object.values(files)[0] ?? null;
}
