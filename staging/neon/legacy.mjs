// Only the local workerd contract imports the application's real KV and R2 adapters.
import { readAccount, readSubscriptionViews, writeAccount } from '../../astro/src/resources/account';
import { readStoredEntitlement } from '../../astro/src/resources/pro';
import { claimExport, readExportUsage } from '../../astro/src/resources/plus';

export async function readLegacy(email) {
    const [profile, views, access, used] = await Promise.all([
        readAccount(email), readSubscriptionViews(email), readStoredEntitlement(email), readExportUsage(email),
    ]);
    return { profile, views, access, used };
}

export { claimExport, writeAccount };
