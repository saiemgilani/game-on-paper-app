import { refreshFeedback } from '../utils/adminFeedback';
import { refreshAccounts, wireAccounts } from '../utils/adminAccountsTab';
import { refreshCustomers, wireCustomers } from '../utils/adminCustomersTab';
import { refreshQueries, wireQueries } from '../utils/adminQueriesTab';
import { refreshRevenue, wireRevenue } from '../utils/adminRevenueTab';
import { wireControls } from './controls';
import { element } from './view';
import { refreshOverview, refreshAudit } from './tabs/overview';
import { refreshGames } from './tabs/games';
import { refreshUpstream, refreshErrors, refreshTraffic, refreshSystem } from './tabs/activity';
import { refreshDq } from './tabs/dq';
import { refreshQa, wireQa } from './tabs/qa';
import { refreshStaleness, wireStaleness } from './tabs/staleness';

wireControls();
wireQa();
wireStaleness();

const refreshers: Record<string, () => Promise<unknown>> = {
  overview: () => Promise.all([refreshOverview(), refreshAudit()]),
  games: refreshGames,
  upstream: refreshUpstream,
  errors: refreshErrors,
  dq: refreshDq,
  qa: refreshQa,
  traffic: refreshTraffic,
  system: refreshSystem,
  staleness: refreshStaleness,
  feedback: refreshFeedback,
};
// the Accounts tab exists only in an owner's render while 'admin-accounts' is enabled for them
if (document.getElementById('accounts')) { refreshers.accounts = refreshAccounts; wireAccounts(); }
// the Customers tab exists only in the owner's render; it loads once per visit, then on its own controls
if (document.getElementById('customers')) { refreshers.customers = () => refreshCustomers(); wireCustomers(); }
// the Queries tab, the owner's too: the timer only retries loading its list; a result is run by hand
if (document.getElementById('queries')) { refreshers.queries = refreshQueries; wireQueries(); }
// the Revenue tab, the owner's too: Stripe is read once per visit, then on its Reload button
if (document.getElementById('revenue')) { refreshers.revenue = refreshRevenue; wireRevenue(); }
// The tab is in the URL fragment, so a tab can be linked and a reload comes
// back to it. An unknown fragment falls back to the overview. ?tab=<name> also
// picks the tab and leaves the fragment to it: /admin?tab=feedback#<threadId>
// is a feedback entry's permalink. Clicking a tab goes back to the plain #<tab>.
let active = 'overview';
const warning = element('refresh-error');

async function refresh(name: string) {
  try {
    await refreshers[name]();
    if (name === active) warning.hidden = true;
  } catch {
    if (name !== active) return;
    warning.textContent = 'Could not refresh this tab. Displayed data may be out of date. This tab refreshes every 45 seconds.';
    warning.hidden = false;
  }
}

function show(name: string, keepHash = false) {
  active = Object.hasOwn(refreshers, name) ? name : 'overview';
  document.querySelectorAll<HTMLElement>('#tabs .nav-link').forEach((x) => x.classList.toggle('active', x.dataset.t === active));
  document.querySelectorAll('.admin-root section').forEach((s) => s.classList.toggle('on', s.id === active));
  if (!keepHash) {
    const u = new URL(location.href);
    u.searchParams.delete('tab');
    u.hash = active;
    if (u.href !== location.href) history.replaceState(null, '', u);
  }
  warning.hidden = true;
  void refresh(active);
}
element('tabs').addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('button') : null;
  if (b?.dataset.t) show(b.dataset.t);
});
const tabParam = new URLSearchParams(location.search).get('tab');
show(tabParam ?? location.hash.slice(1), tabParam !== null && Object.hasOwn(refreshers, tabParam));
setInterval(() => void refresh(active), 45_000);
