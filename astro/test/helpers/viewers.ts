// Signed-in viewers as the middleware puts them on locals (utils/pro.ts ProViewer, utils/plus.ts PlusViewer): a Pro tier
// opens the odds board and with it the basketball market panels (features.ts BBALL_PRO_FLAGS); a Plus row opens neither.
import type { PlusViewer } from '../../src/utils/plus';
import type { ProViewer } from '../../src/utils/pro';

export const PRO_VIEWER: ProViewer = { tier: 'analyst', expires: '2099-01-01T00:00:00Z', addons: [], email: 'pro@example.com' };
export const PLUS_VIEWER: PlusViewer = { tier: 'plus', expires: '2099-01-01T00:00:00Z', addons: [], email: 'plus@example.com' };
