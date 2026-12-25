import { Platform } from 'react-native';
import type { LiveActivity } from 'expo-widgets';
import { getSettingSync, saveSettingSync } from './database';
import {
  OrbitLiveActivityProps,
  OrbitWorkoutLiveActivity,
} from '../widgets/OrbitLiveActivity';

const LIVE_ACTIVITY_ENABLED_KEY = 'live_activity_enabled';

let activeInstance: LiveActivity<OrbitLiveActivityProps> | null = null;

export function isLiveActivitySupported(): boolean {
  return Platform.OS === 'ios';
}

export function isLiveActivityEnabled(): boolean {
  return getSettingSync(LIVE_ACTIVITY_ENABLED_KEY, 'true') === 'true';
}

export function setLiveActivityEnabled(enabled: boolean): void {
  saveSettingSync(LIVE_ACTIVITY_ENABLED_KEY, String(enabled));
}

function getActiveOrExisting(): LiveActivity<OrbitLiveActivityProps> | null {
  if (activeInstance) return activeInstance;
  try {
    const existing = OrbitWorkoutLiveActivity.getInstances();
    if (existing && existing.length > 0) {
      activeInstance = existing[existing.length - 1];
      return activeInstance;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Starts a fresh iOS Lock Screen & Dynamic Island Live Activity for an active workout.
 * Best-effort: never throws on Android, simulators, or unsupported iOS versions.
 */
export async function startWorkoutLiveActivity(
  props: OrbitLiveActivityProps
): Promise<boolean> {
  if (!isLiveActivitySupported() || !isLiveActivityEnabled()) return false;

  try {
    // Clean up any stale Live Activities before starting a new workout
    const existing = OrbitWorkoutLiveActivity.getInstances();
    if (existing && existing.length > 0) {
      for (const inst of existing) {
        try {
          await inst.end('immediate');
        } catch {
          // ignore
        }
      }
    }

    activeInstance = OrbitWorkoutLiveActivity.start(props, 'orbitapp://workout');
    return true;
  } catch (e) {
    console.warn('Live Activity failed to start:', e);
    activeInstance = null;
    return false;
  }
}

/**
 * Updates the active iOS Live Activity with latest lap count, pace, or pause status.
 * Safe to call from both foreground UI and background GPS location task.
 */
export async function updateWorkoutLiveActivity(
  props: OrbitLiveActivityProps
): Promise<boolean> {
  if (!isLiveActivitySupported() || !isLiveActivityEnabled()) return false;

  const inst = getActiveOrExisting();
  if (!inst) return false;

  try {
    await inst.update(props);
    return true;
  } catch (e) {
    console.warn('Live Activity update failed:', e);
    return false;
  }
}

/**
 * Ends the active iOS Live Activity.
 * - On natural workout completion (`finalProps.isFinished === true`), uses `'default'`
 *   dismissal policy so the user sees the celebration summary briefly on their Lock Screen.
 * - On stop/reset, dismisses `'immediate'`.
 */
export async function endWorkoutLiveActivity(
  finalProps?: OrbitLiveActivityProps
): Promise<void> {
  if (!isLiveActivitySupported()) return;

  try {
    const instances = OrbitWorkoutLiveActivity.getInstances();
    const policy = finalProps?.isFinished ? 'default' : 'immediate';

    if (instances && instances.length > 0) {
      for (const inst of instances) {
        try {
          await inst.end(policy, finalProps);
        } catch {
          // ignore
        }
      }
    } else if (activeInstance) {
      await activeInstance.end(policy, finalProps);
    }
  } catch (e) {
    console.warn('Live Activity end failed:', e);
  } finally {
    activeInstance = null;
  }
}

/** Test-only helper to clear cached Live Activity reference. */
export function __resetLiveActivityForTests(): void {
  activeInstance = null;
}
