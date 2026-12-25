import { Platform } from 'react-native';
import {
  isHealthDataAvailableAsync,
  requestAuthorization,
  saveWorkoutSample,
  WorkoutActivityType,
} from '@kingstinct/react-native-healthkit';
import {
  connectAppleHealth,
  disconnectAppleHealth,
  isAppleHealthConnected,
  isWorkoutSyncedToAppleHealth,
  syncWorkoutToAppleHealth,
} from '../appleHealth';
import { DBWorkout, saveSettingSync } from '../database';

const originalOS = Platform.OS;
const setOS = (os: string) =>
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });

beforeEach(() => {
  jest.clearAllMocks();
  disconnectAppleHealth();
  saveSettingSync('apple_health_synced_w_walk', 'false');
  saveSettingSync('apple_health_synced_w_run', 'false');
  (isHealthDataAvailableAsync as jest.Mock).mockResolvedValue(true);
  (requestAuthorization as jest.Mock).mockResolvedValue(true);
});

afterAll(() => setOS(originalOS));

describe('appleHealth service', () => {
  it('requests HealthKit write authorization on iOS and marks connected', async () => {
    setOS('ios');
    const res = await connectAppleHealth();
    expect(res.ok).toBe(true);
    expect(isAppleHealthConnected()).toBe(true);
    expect(requestAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        toShare: expect.arrayContaining([
          'HKWorkoutTypeIdentifier',
          'HKQuantityTypeIdentifierActiveEnergyBurned',
          'HKQuantityTypeIdentifierDistanceWalkingRunning',
        ]),
      })
    );
  });

  it('returns an error on Android without calling HealthKit', async () => {
    setOS('android');
    const res = await connectAppleHealth();
    expect(res.ok).toBe(false);
    expect(requestAuthorization).not.toHaveBeenCalled();
  });

  it('saves an indoor walking workout with calories and distance and deduplicates re-syncs', async () => {
    setOS('ios');
    await connectAppleHealth();

    const workout: DBWorkout = {
      id: 'w_walk',
      startTime: 1_700_000_000_000,
      endTime: 1_700_000_600_000, // 10 min
      mode: 'indoor',
      totalLaps: 8,
      steps: 1000,
      cadence: 100, // walking (<= 130 spm)
      strideLength: 0.75,
      yawDrift: 0.5,
    };

    const first = await syncWorkoutToAppleHealth({
      workout,
      calories: 65,
      distanceMeters: 750,
    });
    expect(first.ok).toBe(true);
    expect(first.alreadySynced).toBeUndefined();
    expect(isWorkoutSyncedToAppleHealth('w_walk')).toBe(true);
    expect(saveWorkoutSample).toHaveBeenCalledWith(
      WorkoutActivityType.walking,
      expect.arrayContaining([
        expect.objectContaining({ quantityType: 'HKQuantityTypeIdentifierActiveEnergyBurned', quantity: 65 }),
        expect.objectContaining({ quantityType: 'HKQuantityTypeIdentifierDistanceWalkingRunning', quantity: 750 }),
      ]),
      expect.any(Date),
      expect.any(Date),
      { distance: 750, energyBurned: 65 },
      expect.objectContaining({ HKExternalUUID: 'w_walk', HKIndoorWorkout: true })
    );

    // Second call deduplicates cleanly
    const second = await syncWorkoutToAppleHealth({
      workout,
      calories: 65,
      distanceMeters: 750,
    });
    expect(second).toEqual({ ok: true, alreadySynced: true });
    expect(saveWorkoutSample).toHaveBeenCalledTimes(1);
  });

  it('classifies fast outdoor sessions (> 4 mph) as Running', async () => {
    setOS('ios');
    await connectAppleHealth();

    const workout: DBWorkout = {
      id: 'w_run',
      startTime: 1_700_000_000_000,
      endTime: 1_700_000_600_000, // 10 min (1/6 hr)
      mode: 'outdoor',
      totalLaps: 5,
      steps: 0,
      cadence: 0,
      strideLength: 0,
      yawDrift: 0,
    };

    // 2000m in 10 min = 7.45 mph -> Running
    const res = await syncWorkoutToAppleHealth({
      workout,
      calories: 140,
      distanceMeters: 2000,
    });
    expect(res.ok).toBe(true);
    expect(saveWorkoutSample).toHaveBeenCalledWith(
      WorkoutActivityType.running,
      expect.any(Array),
      expect.any(Date),
      expect.any(Date),
      { distance: 2000, energyBurned: 140 },
      expect.objectContaining({ HKExternalUUID: 'w_run', HKIndoorWorkout: false })
    );
  });
});
