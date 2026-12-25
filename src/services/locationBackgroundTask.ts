import * as TaskManager from 'expo-task-manager';
import { DeviceEventEmitter } from 'react-native';
import { getSettingSync, saveSettingSync, DBWorkoutLap } from './database';
import {
  outdoorReducer,
  OutdoorDetectorState,
  GeoPoint,
  haversineDistance,
} from '../logic/outdoorLapDetector';
import { notifyLapCompleted, notifyTargetReached } from './notifications';
import { buildLapCueText, speakLapCue } from './voiceCues';
import {
  updateWorkoutLiveActivity,
  endWorkoutLiveActivity,
} from './liveActivity';
import {
  GhostPacerConfig,
  GhostPacerState,
  evaluateGhostPacer,
} from '../logic/ghostPacer';

export const BACKGROUND_LOCATION_TASK_NAME = 'com.senth.lapcounter.background-location';

export interface LocationTaskUpdate {
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number;
  };
  timestamp: number;
}

type StoredLapSplit = Omit<DBWorkoutLap, 'workoutId'>;

if (typeof TaskManager.defineTask === 'function') {
  TaskManager.defineTask(BACKGROUND_LOCATION_TASK_NAME, async ({ data, error }) => {
    if (error) {
      console.warn('Background location task error:', error.message);
      return;
    }
    if (!data) return;

    const { locations } = data as { locations: LocationTaskUpdate[] };
    if (!locations || locations.length === 0) return;

    // Load active session flags
    const stateStr = getSettingSync('active_outdoor_detector_state', '');
    if (!stateStr) {
      // No active outdoor session
      return;
    }

    let state: OutdoorDetectorState;
    try {
      state = JSON.parse(stateStr);
    } catch (e) {
      console.warn('Failed to parse active outdoor detector state in background:', e);
      return;
    }

    // If session is already finished or idle, ignore location updates
    if (state.phase === 'idle' || state.phase === 'finished') {
      return;
    }

    // Load path and timing settings
    const pathStr = getSettingSync('active_outdoor_gps_path', '[]');
    let gpsPath: Array<GeoPoint & { timestamp: number }> = [];
    try {
      gpsPath = JSON.parse(pathStr);
    } catch {
      gpsPath = [];
    }

    const splitsStr = getSettingSync('active_outdoor_lap_splits', '[]');
    let lapSplits: StoredLapSplit[] = [];
    try {
      lapSplits = JSON.parse(splitsStr);
    } catch {
      lapSplits = [];
    }

    const ghostCfgStr = getSettingSync('active_outdoor_ghost_config', '');
    let ghostConfig: GhostPacerConfig = { mode: 'none' };
    if (ghostCfgStr) {
      try {
        ghostConfig = JSON.parse(ghostCfgStr);
      } catch {
        ghostConfig = { mode: 'none' };
      }
    }

    const sessionStartTs = Number(getSettingSync('active_outdoor_start_ts', '0'));
    const totalPausedMs = Number(getSettingSync('active_outdoor_paused_ms', '0'));
    const isPaused = getSettingSync('active_outdoor_is_paused', 'false') === 'true';
    let lastLapTs = Number(getSettingSync('active_outdoor_last_lap_ts', String(sessionStartTs || Date.now())));
    let lastLapPathIdx = Number(getSettingSync('active_outdoor_last_lap_path_idx', '0'));

    // If session is paused, we don't process lap ticks (same behavior as foreground)
    if (isPaused) {
      return;
    }

    let stateChanged = false;
    let lapIncremented = false;
    let latestGhostState: GhostPacerState | null = null;
    const oldLapCount = state.count;

    for (const loc of locations) {
      const pointTs = loc.timestamp || Date.now();
      const point: GeoPoint = {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
        accuracy: loc.coords.accuracy,
      };

      // Append point to the GPS path
      gpsPath.push({
        ...point,
        timestamp: pointTs,
      });

      const prevCount = state.count;

      // Update state machine via reducer
      const nextState = outdoorReducer(state, {
        type: 'tick',
        input: {
          now: pointTs,
          position: point,
        },
      });

      state = nextState;
      stateChanged = true;

      if (state.count > prevCount) {
        lapIncremented = true;
        const lapDuration = Math.max(1, Math.round((pointTs - lastLapTs) / 1000));
        let lapDistanceM = 0;
        const startIdx = Math.max(0, lastLapPathIdx);
        for (let i = startIdx + 1; i < gpsPath.length; i++) {
          lapDistanceM += haversineDistance(gpsPath[i - 1], gpsPath[i]);
        }
        lapSplits.push({
          lapNumber: state.count,
          durationSeconds: lapDuration,
          steps: 0,
          distanceMeters: Number(lapDistanceM.toFixed(1)),
          timestamp: pointTs,
        });
        lastLapTs = pointTs;
        lastLapPathIdx = Math.max(0, gpsPath.length - 1);

        if (ghostConfig.mode !== 'none') {
          latestGhostState = evaluateGhostPacer({
            lapNumber: state.count,
            lapElapsedSeconds: lapDuration,
            config: ghostConfig,
          });
        }
      }

      // If finished, stop processing further points
      if (state.phase === 'finished') {
        break;
      }
    }

    if (stateChanged) {
      // Calculate elapsed time
      const elapsed = sessionStartTs > 0 ? Math.floor((Date.now() - sessionStartTs - totalPausedMs) / 1000) : 0;
      saveSettingSync('active_outdoor_elapsed_seconds', String(elapsed));

      // Persist the updated state, path, and lap splits back to SQLite key-value settings
      saveSettingSync('active_outdoor_detector_state', JSON.stringify(state));
      saveSettingSync('active_outdoor_gps_path', JSON.stringify(gpsPath));
      saveSettingSync('active_outdoor_lap_splits', JSON.stringify(lapSplits));
      saveSettingSync('active_outdoor_last_lap_ts', String(lastLapTs));
      saveSettingSync('active_outdoor_last_lap_path_idx', String(lastLapPathIdx));
      if (latestGhostState) {
        saveSettingSync('active_outdoor_ghost_state', JSON.stringify(latestGhostState));
      }

      // Trigger notifications if lap count increased or finished
      if (lapIncremented && state.count > oldLapCount) {
        const target = state.config.targetLaps;
        if (state.phase === 'finished') {
          void notifyTargetReached(state.count, target);
        } else {
          void notifyLapCompleted(state.count, target, latestGhostState?.coachCue ?? null);
        }

        // Locked-screen voice cue (iOS requires the `audio` UIBackgroundMode).
        // De-duplicated against the foreground effect via session start + lap number.
        const voiceEnabled = getSettingSync('voiceCuesEnabled', 'true') === 'true';
        if (voiceEnabled) {
          void speakLapCue({
            sessionId: sessionStartTs > 0 ? sessionStartTs : null,
            lapNumber: state.count,
            text: buildLapCueText({
              lapNumber: state.count,
              totalElapsedSeconds: elapsed,
              coachCue: latestGhostState?.coachCue ?? null,
            }),
          });
        }
      }

      // Update iOS Lock Screen & Dynamic Island Live Activity directly from background
      if (lapIncremented || state.phase === 'finished') {
        let totalDistM = 0;
        for (let i = 1; i < gpsPath.length; i++) {
          totalDistM += haversineDistance(gpsPath[i - 1], gpsPath[i]);
        }
        const distMiles = (totalDistM / 1609.34).toFixed(2);
        const ghostLabel = latestGhostState
          ? latestGhostState.isAhead
            ? `⚡ -${Math.abs(Math.round(latestGhostState.splitDeltaSeconds))}s Ahead`
            : `🐢 +${Math.abs(Math.round(latestGhostState.splitDeltaSeconds))}s Behind`
          : undefined;
        const livePayload = {
          laps: state.count,
          targetLaps: state.config.targetLaps,
          mode: 'outdoor' as const,
          isPaused: false,
          isFinished: state.phase === 'finished',
          timerStartMs: (sessionStartTs || Date.now()) + totalPausedMs,
          ghostLabel,
          metricLine: `${distMiles} mi`,
        };
        if (state.phase === 'finished') {
          void endWorkoutLiveActivity(livePayload);
        } else {
          void updateWorkoutLiveActivity(livePayload);
        }
      }

      // Broadcast update to foreground UI listeners
      DeviceEventEmitter.emit('active-session-update', {
        outdoorState: state,
        gpsPath,
        elapsedSeconds: elapsed,
        lapSplits,
        lastLapTs,
        ghostState: latestGhostState,
      });
    }
  });
}
