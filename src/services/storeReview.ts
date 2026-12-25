import * as StoreReview from 'expo-store-review';
import { getSettingSync, saveSettingSync } from './database';

const COMPLETED_WORKOUTS_KEY = 'review_completed_workouts_count';
const LAST_PROMPTED_VERSION_KEY = 'review_last_prompted_version';

/** Minimum number of completed workouts before asking for a rating. */
export const MIN_WORKOUTS_FOR_REVIEW = 2;

/**
 * Records a completed workout and, when appropriate, triggers the native
 * in-app review dialog.
 *
 * Safeguards:
 *  - Waits until the user has completed at least 2 workouts.
 *  - Prompts at most once per app version.
 *  - Checks `StoreReview.isAvailableAsync()` before calling `requestReview()`.
 *  - Never throws into the caller.
 */
export async function maybeRequestStoreReview(appVersion: string): Promise<boolean> {
  try {
    const prevCount = parseInt(getSettingSync(COMPLETED_WORKOUTS_KEY, '0'), 10);
    const nextCount = (Number.isFinite(prevCount) ? prevCount : 0) + 1;
    saveSettingSync(COMPLETED_WORKOUTS_KEY, String(nextCount));

    if (nextCount < MIN_WORKOUTS_FOR_REVIEW) return false;
    if (getSettingSync(LAST_PROMPTED_VERSION_KEY, '') === appVersion) return false;

    const available = await StoreReview.isAvailableAsync();
    if (!available) return false;

    await StoreReview.requestReview();
    saveSettingSync(LAST_PROMPTED_VERSION_KEY, appVersion);
    return true;
  } catch (e) {
    console.warn('Store review prompt failed:', e);
    return false;
  }
}
