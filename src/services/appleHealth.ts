import { Platform } from 'react-native';
import {
  isHealthDataAvailable,
  isHealthDataAvailableAsync,
  requestAuthorization,
  saveWorkoutSample,
  WorkoutActivityType,
  QuantitySampleForSaving,
} from '@kingstinct/react-native-healthkit';
import { DBWorkout, getSettingSync, saveSettingSync } from './database';

const CONNECTED_KEY = 'apple_health_connected';
const AUTO_SYNC_KEY = 'apple_health_auto_sync';
const SYNCED_PREFIX = 'apple_health_synced_';

export interface AppleHealthSyncResult {
  ok: boolean;
  alreadySynced?: boolean;
  error?: string;
}

/**
 * Returns true if Apple HealthKit is supported on this device (iOS only).
 */
export function isAppleHealthSupported(): boolean {
  if (Platform.OS !== 'ios') return false;
  try {
    return isHealthDataAvailable();
  } catch {
    return false;
  }
}

export function isAppleHealthConnected(): boolean {
  return getSettingSync(CONNECTED_KEY, 'false') === 'true';
}

export function isAppleHealthAutoSyncEnabled(): boolean {
  return getSettingSync(AUTO_SYNC_KEY, 'false') === 'true';
}

export function setAppleHealthAutoSyncEnabled(enabled: boolean): void {
  saveSettingSync(AUTO_SYNC_KEY, String(enabled));
}

export function isWorkoutSyncedToAppleHealth(workoutId: string): boolean {
  return getSettingSync(`${SYNCED_PREFIX}${workoutId}`, 'false') === 'true';
}

export function disconnectAppleHealth(): void {
  saveSettingSync(CONNECTED_KEY, 'false');
  saveSettingSync(AUTO_SYNC_KEY, 'false');
}

/**
 * Prompts the user for Apple HealthKit write permissions so Orbit can save
 * completed workouts, active calories, and walking/running distance to close
 * their Apple Fitness rings.
 */
export async function connectAppleHealth(): Promise<{ ok: boolean; error?: string }> {
  if (Platform.OS !== 'ios') {
    return { ok: false, error: 'Apple Health is only available on iPhone.' };
  }

  try {
    const available = await isHealthDataAvailableAsync();
    if (!available) {
      return { ok: false, error: 'Apple Health is not available on this device.' };
    }

    const granted = await requestAuthorization({
      toShare: [
        'HKWorkoutTypeIdentifier',
        'HKQuantityTypeIdentifierActiveEnergyBurned',
        'HKQuantityTypeIdentifierDistanceWalkingRunning',
      ],
      toRead: ['HKWorkoutTypeIdentifier'],
    });

    if (!granted) {
      return {
        ok: false,
        error: 'Permission not granted. You can enable Orbit in the Apple Health app → Sharing → Apps.',
      };
    }

    saveSettingSync(CONNECTED_KEY, 'true');
    saveSettingSync(AUTO_SYNC_KEY, 'true');
    return { ok: true };
  } catch (e) {
    console.warn('Apple Health authorization error:', e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Unable to connect to Apple Health.',
    };
  }
}

/**
 * Saves a completed Orbit workout to Apple HealthKit with activity type
 * (Walking vs Running), active energy burned (kcal), and distance (meters).
 * Safe to call repeatedly — deduplicates per workout ID.
 */
export async function syncWorkoutToAppleHealth(params: {
  workout: DBWorkout;
  calories: number;
  distanceMeters: number;
}): Promise<AppleHealthSyncResult> {
  const { workout, calories, distanceMeters } = params;

  if (Platform.OS !== 'ios') {
    return { ok: false, error: 'Apple Health is only available on iPhone.' };
  }

  if (isWorkoutSyncedToAppleHealth(workout.id)) {
    return { ok: true, alreadySynced: true };
  }

  try {
    const available = await isHealthDataAvailableAsync();
    if (!available) {
      return { ok: false, error: 'Apple Health is not available on this device.' };
    }

    // Ensure authorization if not yet connected
    if (!isAppleHealthConnected()) {
      const auth = await connectAppleHealth();
      if (!auth.ok) return { ok: false, error: auth.error };
    }

    const startDate = new Date(workout.startTime);
    const endDate = new Date(
      workout.endTime > workout.startTime ? workout.endTime : workout.startTime + 1000
    );
    const durationSec = Math.max(1, (endDate.getTime() - startDate.getTime()) / 1000);

    // Choose Walking vs Running based on indoor cadence or outdoor speed
    let isRunning = false;
    if (workout.mode === 'indoor') {
      isRunning = workout.cadence > 130;
    } else if (distanceMeters > 0) {
      const speedMph = (distanceMeters / 1609.34) / (durationSec / 3600);
      isRunning = speedMph > 4.0;
    }

    const activityType = isRunning
      ? WorkoutActivityType.running
      : WorkoutActivityType.walking;

    const quantities: QuantitySampleForSaving[] = [];
    if (calories > 0) {
      quantities.push({
        startDate,
        endDate,
        quantityType: 'HKQuantityTypeIdentifierActiveEnergyBurned',
        quantity: calories,
        unit: 'kcal',
      });
    }
    if (distanceMeters > 0) {
      quantities.push({
        startDate,
        endDate,
        quantityType: 'HKQuantityTypeIdentifierDistanceWalkingRunning',
        quantity: Math.round(distanceMeters),
        unit: 'm',
      });
    }

    await saveWorkoutSample(
      activityType,
      quantities,
      startDate,
      endDate,
      {
        distance: distanceMeters > 0 ? Math.round(distanceMeters) : undefined,
        energyBurned: calories > 0 ? calories : undefined,
      },
      {
        HKExternalUUID: workout.id,
        HKIndoorWorkout: workout.mode === 'indoor',
      }
    );

    saveSettingSync(`${SYNCED_PREFIX}${workout.id}`, 'true');
    return { ok: true };
  } catch (e) {
    console.warn('Apple Health workout save failed:', e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to save workout to Apple Health.',
    };
  }
}
