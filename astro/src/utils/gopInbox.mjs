// The #gop-inbox Discord forum, defined once for the admin changelog (scripts/admin-changelog.mjs, run by
// Node at deploy time) and the admin Feedback tab (utils/adminFeedback.ts, in the browser). Plain .mjs with
// no imports, so both can load it.

/** the GameOnPaper Discord server that holds #gop-inbox (ClaudeCowork ledgers/gop-inbox/config.json guild_id) */
export const GOP_GUILD = '1575285163464728751';

/** a #gop-inbox post's thread
 * @param {string} id the thread id
 * @returns {string}
 */
export const threadUrl = (id) => `https://discord.com/channels/${GOP_GUILD}/${id}`;
