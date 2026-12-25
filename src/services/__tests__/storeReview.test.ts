import * as StoreReview from 'expo-store-review';
import { maybeRequestStoreReview } from '../storeReview';
import { getDatabase } from '../database';

function resetReviewSettings() {
  const db = getDatabase()!;
  db.runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['review_completed_workouts_count', '0']);
  db.runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['review_last_prompted_version', '']);
}

beforeEach(() => {
  resetReviewSettings();
  jest.clearAllMocks();
});

describe('maybeRequestStoreReview', () => {
  it('does not prompt after the first completed workout', async () => {
    expect(await maybeRequestStoreReview('1.0.2')).toBe(false);
    expect(StoreReview.requestReview).not.toHaveBeenCalled();
  });

  it('prompts on the second completed workout', async () => {
    await maybeRequestStoreReview('1.0.2');
    expect(await maybeRequestStoreReview('1.0.2')).toBe(true);
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(1);
  });

  it('prompts at most once per app version', async () => {
    await maybeRequestStoreReview('1.0.2');
    await maybeRequestStoreReview('1.0.2');
    await maybeRequestStoreReview('1.0.2');
    await maybeRequestStoreReview('1.0.2');
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(1);

    // A new version may prompt again
    expect(await maybeRequestStoreReview('1.0.3')).toBe(true);
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(2);
  });

  it('skips when in-app review is unavailable (e.g. TestFlight)', async () => {
    (StoreReview.isAvailableAsync as jest.Mock).mockResolvedValue(false);
    await maybeRequestStoreReview('1.0.2');
    expect(await maybeRequestStoreReview('1.0.2')).toBe(false);
    expect(StoreReview.requestReview).not.toHaveBeenCalled();
    (StoreReview.isAvailableAsync as jest.Mock).mockResolvedValue(true);
  });

  it('never throws if the native review call fails', async () => {
    (StoreReview.requestReview as jest.Mock).mockRejectedValueOnce(new Error('native failure'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await maybeRequestStoreReview('1.0.2');
    await expect(maybeRequestStoreReview('1.0.2')).resolves.toBe(false);
    warn.mockRestore();
  });
});
