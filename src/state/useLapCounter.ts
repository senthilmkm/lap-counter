import { AppState, DeviceEventEmitter } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import {
  BleAggregator,
  BleScannerHandle,
  startBleScan,
} from '../sensors/bleScanner';
import {
  MotionTrackerHandle,
  startMotionTracker,
} from '../sensors/motionTracker';
import {
  LocationTrackerHandle,
  ensureLocationPermission,
  startLocationTracking,
  startBackgroundLocationTracking,
  stopBackgroundLocationTracking,
} from '../sensors/locationTracker';
import '../services/locationBackgroundTask';
import {
  createInitialState,
  DEFAULT_CONFIG,
  DetectorConfig,
  DetectorState,
  reducer,
  statusLabel,
} from '../logic/lapDetector';
import {
  createInitialOutdoorState,
  DEFAULT_OUTDOOR_CONFIG,
  GeoPoint,
  haversineDistance,
  OutdoorDetectorConfig,
  OutdoorDetectorState,
  outdoorReducer,
  outdoorStatusLabel,
} from '../logic/outdoorLapDetector';
import { lapHaptic, targetReachedHaptic } from '../services/haptics';
import {
  cancelAllNotifications,
  ensureNotificationPermission,
  installForegroundHandler,
  notifyTargetReached,
  notifyIndoorBackgroundWarning,
} from '../services/notifications';
import {
  registerBackgroundTask,
  unregisterBackgroundTask,
} from '../services/backgroundTask';
import { buildLapCueText, speakLapCue } from '../services/voiceCues';
import { getSettingSync, saveSettingSync, DBWorkoutLap } from '../services/database';
import {
  GhostMode,
  GhostPacerConfig,
  GhostPacerState,
  evaluateGhostPacer,
} from '../logic/ghostPacer';

export type RecordedLapSplit = Omit<DBWorkoutLap, 'workoutId'>;

/** Free-tier guardrails for manual `-1` lap undo (prevents infinite free-session abuse). */
export const FREE_MAX_LAP_UNDOS_PER_SESSION = 2;
export const FREE_LAP_UNDO_WINDOW_MS = 30_000;

export type AdjustLapResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_running' | 'at_zero' | 'free_undo_limit' | 'free_undo_window';
    };

const KEEP_AWAKE_TAG = 'lap-counter-session';
const TICK_INTERVAL_MS = 1000;

export type SessionError = { message: string };

/**
 * Where the user is walking. `indoor` uses BLE+magnetic+IMU fingerprinting;
 * `outdoor` uses GPS positioning.
 */
export type LapMode = 'indoor' | 'outdoor';

export type ActiveDetectorState = DetectorState | OutdoorDetectorState;

/**
 * Combined config accepted by `start()`. The `mode` field is optional:
 * if omitted, the current mode (set via `setMode`) is used. Mode-specific
 * fields are forwarded to the matching reducer.
 */
export type StartConfig = {
  mode?: LapMode;
  disableBle?: boolean;
  voiceCuesEnabled?: boolean;
  ghostMode?: GhostMode;
  ghostTargetLapSeconds?: number;
  prLapSeconds?: number;
  negativeSplitFactor?: number;
} & Partial<DetectorConfig> &
  Partial<OutdoorDetectorConfig>;

/**
 * React hook that owns the entire session lifecycle for either mode:
 *
 *   indoor  → BLE fingerprinting + magnetometer + IMU
 *   outdoor → GPS positioning (Haversine distance from start point)
 *
 * Both modes share the side-effect plumbing (haptics, notifications,
 * background-fetch task, keep-awake) so the user-facing UX is uniform
 * regardless of which sensors are active under the hood.
 */
export function useLapCounter() {
  const [mode, _setMode] = useState<LapMode>('indoor');
  const [indoorState, indoorDispatch] = useReducer(reducer, undefined, () =>
    createInitialState()
  );
  
  // Premium and UX features state
  const [isPaused, setIsPaused] = useState(false);
  const [gpsPath, setGpsPath] = useState<Array<GeoPoint & { timestamp: number }>>([]);
  const [weatherSuggest, setWeatherSuggest] = useState<{ temp: number; condition: string; code: number } | null>(null);
  const [voiceCuesEnabled, setVoiceCuesEnabled] = useState(() => getSettingSync('voiceCuesEnabled', 'true') === 'true');
  const [ghostConfig, setGhostConfig] = useState<GhostPacerConfig>({ mode: 'none' });
  const [ghostState, setGhostState] = useState<GhostPacerState | null>(null);
  const [lapSplits, setLapSplits] = useState<RecordedLapSplit[]>([]);
  const [currentLapElapsedSeconds, setCurrentLapElapsedSeconds] = useState(0);
  const [freeUndosUsed, setFreeUndosUsed] = useState(0);
  const freeUndosUsedRef = useRef(0);
  const lastLapTsRef = useRef<number | null>(null);
  const lastLapStepsRef = useRef<number>(0);
  const lastLapPathIdxRef = useRef<number>(0);
  const lapSplitsRef = useRef<RecordedLapSplit[]>([]);

  const handleSetVoiceCuesEnabled = useCallback((val: boolean) => {
    setVoiceCuesEnabled(val);
    saveSettingSync('voiceCuesEnabled', String(val));
  }, []);

  const isPausedRef = useRef(false);
  const pauseStartTsRef = useRef<number | null>(null);
  const totalPausedMsRef = useRef<number>(0);
  const lastWeatherFetchRef = useRef<number>(0);
  const [outdoorState, outdoorDispatch] = useReducer(
    outdoorReducer,
    undefined,
    () => createInitialOutdoorState()
  );

  const activeState: ActiveDetectorState =
    mode === 'indoor' ? indoorState : outdoorState;
  const activeStatus =
    mode === 'indoor'
      ? statusLabel(indoorState)
      : outdoorStatusLabel(outdoorState);

  const bleHandleRef = useRef<BleScannerHandle | null>(null);
  const motionHandleRef = useRef<MotionTrackerHandle | null>(null);
  const locationHandleRef = useRef<LocationTrackerHandle | null>(null);
  const aggregatorRef = useRef<BleAggregator>(new BleAggregator(5000));
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const errorRef = useRef<SessionError | null>(null);
  const startingRef = useRef(false);
  const lastHapticCount = useRef(0);
  const targetNotifiedRef = useRef(false);
  const disableBleRef = useRef(false);
  const prevPhaseRef = useRef<string>('idle');

  const [prewarmLocation, setPrewarmLocation] = useState<GeoPoint | null>(null);
  const [sessionStartTs, setSessionStartTs] = useState<number | null>(null);
  const [sessionEndTs, setSessionEndTs] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    installForegroundHandler();
  }, []);

  const onLocationUpdateRef = useRef<(point: GeoPoint) => void>(() => {});
  const onLocationErrorRef = useRef<(err: Error) => void>(() => {});

  useEffect(() => {
    onLocationUpdateRef.current = (point: GeoPoint) => {
      setPrewarmLocation(point);
      const isRunning = outdoorState.phase !== 'idle' && outdoorState.phase !== 'finished';
      if (isRunning && !isPausedRef.current) {
        setGpsPath((prev) => [...prev, { ...point, timestamp: Date.now() }]);
        outdoorDispatch({
          type: 'tick',
          input: { now: Date.now(), position: point },
        });
      }
    };
  }, [outdoorState.phase]);

  useEffect(() => {
    onLocationErrorRef.current = (err: Error) => {
      console.warn('GPS tracker error:', err.message);
      const isRunning = outdoorState.phase !== 'idle' && outdoorState.phase !== 'finished';
      if (isRunning && !isPausedRef.current) {
        errorRef.current = { message: err.message };
      }
    };
  }, [outdoorState.phase]);

  // Synchronizes the outdoor state, GPS path, and elapsed stopwatch duration from SQLite
  const syncOutdoorStateFromDb = useCallback(() => {
    const stateStr = getSettingSync('active_outdoor_detector_state', '');
    if (!stateStr) return;
    try {
      const dbState = JSON.parse(stateStr);
      outdoorDispatch({ type: 'sync_state', state: dbState });
      
      const pathStr = getSettingSync('active_outdoor_gps_path', '[]');
      setGpsPath(JSON.parse(pathStr));
      
      const elapsed = Number(getSettingSync('active_outdoor_elapsed_seconds', '0'));
      setElapsedSeconds(elapsed);

      const splitsStr = getSettingSync('active_outdoor_lap_splits', '[]');
      const parsedSplits: RecordedLapSplit[] = JSON.parse(splitsStr);
      lapSplitsRef.current = parsedSplits;
      setLapSplits(parsedSplits);

      const lastLapTs = Number(getSettingSync('active_outdoor_last_lap_ts', '0'));
      if (lastLapTs > 0) {
        lastLapTsRef.current = lastLapTs;
        setCurrentLapElapsedSeconds(Math.max(0, Math.floor((Date.now() - lastLapTs) / 1000)));
      }

      const ghostStateStr = getSettingSync('active_outdoor_ghost_state', '');
      if (ghostStateStr) {
        setGhostState(JSON.parse(ghostStateStr));
      }
      
      const paused = getSettingSync('active_outdoor_is_paused', 'false') === 'true';
      setIsPaused(paused);
      isPausedRef.current = paused;
    } catch (e) {
      console.warn('Failed to sync outdoor state from DB:', e);
    }
  }, []);

  // Listen to background updates via DeviceEventEmitter
  useEffect(() => {
    if (mode !== 'outdoor') return;

    const sub = DeviceEventEmitter.addListener('active-session-update', (eventData) => {
      if (isPausedRef.current) return;
      outdoorDispatch({ type: 'sync_state', state: eventData.outdoorState });
      setGpsPath(eventData.gpsPath);
      setElapsedSeconds(eventData.elapsedSeconds);
      if (Array.isArray(eventData.lapSplits)) {
        lapSplitsRef.current = eventData.lapSplits;
        setLapSplits(eventData.lapSplits);
      }
      if (typeof eventData.lastLapTs === 'number' && eventData.lastLapTs > 0) {
        lastLapTsRef.current = eventData.lastLapTs;
        setCurrentLapElapsedSeconds(Math.max(0, Math.floor((Date.now() - eventData.lastLapTs) / 1000)));
      }
      if (eventData.ghostState) {
        setGhostState(eventData.ghostState);
      }
    });

    return () => {
      sub.remove();
    };
  }, [mode]);

  // Sync from DB whenever the app is brought back to the foreground
  useEffect(() => {
    if (mode !== 'outdoor') return;

    const handleAppStateChange = (nextState: string) => {
      if (nextState === 'active') {
        syncOutdoorStateFromDb();
      }
    };

    const sub = AppState.addEventListener('change', handleAppStateChange);
    syncOutdoorStateFromDb(); // Sync on mount/mode switch

    return () => {
      sub.remove();
    };
  }, [mode, syncOutdoorStateFromDb]);

  // Send a local notification warning if the app is backgrounded/locked during an active indoor session
  useEffect(() => {
    if (mode !== 'indoor') return;

    const handleAppStateChange = (nextAppState: string) => {
      if (nextAppState === 'background') {
        const isRunning = indoorState.phase !== 'idle' && indoorState.phase !== 'finished';
        const isPaused = isPausedRef.current;
        if (isRunning && !isPaused) {
          void notifyIndoorBackgroundWarning();
        }
      }
    };

    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      sub.remove();
    };
  }, [mode, indoorState.phase]);

  // Prewarm/foreground location tracker when the session is idle
  useEffect(() => {
    const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
    if (isTesting) return;

    // Only prewarm in foreground if session is not active
    const isRunning = outdoorState.phase !== 'idle' && outdoorState.phase !== 'finished';
    if (isRunning) return;

    let activeTracker: LocationTrackerHandle | null = null;
    let isActive = true;
    
    const run = async () => {
      if (mode === 'outdoor') {
        try {
          const perm = await ensureLocationPermission();
          if (perm.foreground && isActive) {
            const tracker = await startLocationTracking(
              (point) => {
                if (isActive) {
                  onLocationUpdateRef.current(point);
                }
              },
              (err) => {
                if (isActive) {
                  onLocationErrorRef.current(err);
                }
              }
            );
            if (isActive) {
              activeTracker = tracker;
              locationHandleRef.current = tracker;
            } else {
              void tracker.stop();
            }
          }
        } catch (e) {
          console.warn('GPS tracker setup error:', e);
        }
      } else {
        setPrewarmLocation(null);
      }
    };

    run();

    return () => {
      isActive = false;
      if (activeTracker) {
        void activeTracker.stop();
        activeTracker = null;
        locationHandleRef.current = null;
      }
    };
  }, [mode, outdoorState.phase]);


  const teardown = useCallback(async (options?: { forceStopGps?: boolean }) => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    bleHandleRef.current?.stop();
    bleHandleRef.current = null;
    motionHandleRef.current?.stop();
    motionHandleRef.current = null;

    // Stop background location tracking and clear session variables
    await stopBackgroundLocationTracking();
    saveSettingSync('active_outdoor_detector_state', '');
    saveSettingSync('active_outdoor_gps_path', '');
    saveSettingSync('active_outdoor_start_ts', '');
    saveSettingSync('active_outdoor_paused_ms', '');
    saveSettingSync('active_outdoor_is_paused', '');
    saveSettingSync('active_outdoor_elapsed_seconds', '');
    saveSettingSync('active_outdoor_lap_splits', '');
    saveSettingSync('active_outdoor_last_lap_ts', '');
    saveSettingSync('active_outdoor_last_lap_path_idx', '');
    saveSettingSync('active_outdoor_ghost_config', '');
    saveSettingSync('active_outdoor_ghost_state', '');

    const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
    if (locationHandleRef.current && (options?.forceStopGps || isTesting)) {
      try {
        await locationHandleRef.current.stop();
      } catch {
        // ignore — best-effort teardown
      }
      locationHandleRef.current = null;
    }
    aggregatorRef.current.reset();
    deactivateKeepAwake(KEEP_AWAKE_TAG);
    await unregisterBackgroundTask();
  }, []);

  /**
   * Switch between indoor and outdoor BEFORE a session starts. Switching
   * mid-session would mix detector states; callers must `reset()` first.
   */
  const setMode = useCallback(
    (next: LapMode) => {
      if (next === mode) return;
      if (indoorState.phase !== 'idle' || outdoorState.phase !== 'idle') {
        // Refuse silently — caller should stop / reset before switching.
        return;
      }
      _setMode(next);
      if (next === 'indoor') {
        void teardown({ forceStopGps: true });
      }
    },
    [mode, indoorState.phase, outdoorState.phase, teardown]
  );

  // Weather suggestion fetcher linked to pre-warmed GPS coordinates
  useEffect(() => {
    const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
    if (!prewarmLocation || isTesting) return;
    const now = Date.now();
    // Cache check: only fetch once every 5 minutes to preserve network/battery
    if (now - lastWeatherFetchRef.current < 300000) return;
    lastWeatherFetchRef.current = now;

    const fetchWeather = async () => {
      try {
        const response = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${prewarmLocation.latitude.toFixed(4)}&longitude=${prewarmLocation.longitude.toFixed(4)}&current=temperature_2m,weather_code`
        );
        const data = await response.json();
        if (data && data.current) {
          const temp = Math.round(data.current.temperature_2m);
          const code = data.current.weather_code;
          let cond = 'Clear Skies';
          if (code >= 1 && code <= 3) cond = 'Partly Cloudy';
          else if (code >= 45 && code <= 48) cond = 'Foggy';
          else if (code >= 51 && code <= 67) cond = 'Drizzle/Rain';
          else if (code >= 71 && code <= 77) cond = 'Snowy';
          else if (code >= 80 && code <= 82) cond = 'Rain Showers';
          else if (code >= 85 && code <= 86) cond = 'Snow Showers';
          else if (code >= 95 && code <= 99) cond = 'Thunderstorm';
          
          setWeatherSuggest({ temp, code, condition: cond });
        }
      } catch (e) {
        console.warn('Weather API fetch failed:', e);
      }
    };
    fetchWeather();
  }, [prewarmLocation]);

  const pause = useCallback(() => {
    const isRunning = activeState.phase !== 'idle' && activeState.phase !== 'finished';
    if (!isRunning || isPausedRef.current) return;
    
    setIsPaused(true);
    isPausedRef.current = true;
    pauseStartTsRef.current = Date.now();
    
    if (mode === 'outdoor') {
      saveSettingSync('active_outdoor_is_paused', 'true');
      saveSettingSync('active_outdoor_pause_start_ts', String(Date.now()));
    }
    
    void lapHaptic();
  }, [activeState.phase, mode]);

  const resume = useCallback(() => {
    const isRunning = activeState.phase !== 'idle' && activeState.phase !== 'finished';
    if (!isRunning || !isPausedRef.current) return;
    
    const pauseDuration = Date.now() - (pauseStartTsRef.current ?? Date.now());
    totalPausedMsRef.current += pauseDuration;
    
    setIsPaused(false);
    isPausedRef.current = false;
    pauseStartTsRef.current = null;
    
    if (mode === 'outdoor') {
      saveSettingSync('active_outdoor_is_paused', 'false');
      const accumulatedPaused = Number(getSettingSync('active_outdoor_paused_ms', '0')) + pauseDuration;
      saveSettingSync('active_outdoor_paused_ms', String(accumulatedPaused));
    }
    
    void lapHaptic();
  }, [activeState.phase, mode]);

  const start = useCallback(
    async (
      config?: StartConfig & {
        isPremium?: boolean;
        gpsModePremiumGated?: boolean;
        maxFreeLaps?: number;
      }
    ) => {
      if (startingRef.current) return;
      startingRef.current = true;
      errorRef.current = null;
      lastHapticCount.current = 0;
      targetNotifiedRef.current = false;
      disableBleRef.current = config?.disableBle ?? false;
      
      // Reset premium states
      setIsPaused(false);
      isPausedRef.current = false;
      pauseStartTsRef.current = null;
      totalPausedMsRef.current = 0;
      setGpsPath([]);

      const requestedMode = config?.mode ?? mode;
      if (requestedMode !== mode) _setMode(requestedMode);

      const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
      const isPremium = config?.isPremium ?? isTesting;
      const gpsModePremiumGated = config?.gpsModePremiumGated ?? false;

      // Subscription check: block Outdoor GPS mode start for Free tier if gated
      if (!isPremium && requestedMode === 'outdoor' && gpsModePremiumGated) {
        errorRef.current = { message: 'Outdoor GPS mode requires an Orbit Pro subscription.' };
        startingRef.current = false;
        return;
      }

      // Ghost Pacer gating check: PR Ghost & Negative Split require Premium subscription
      const ghostMode = config?.ghostMode ?? 'none';
      if (!isPremium && (ghostMode === 'pr_ghost' || ghostMode === 'negative_split')) {
        errorRef.current = { message: 'PR Ghost Pacer and Negative Splits require an Orbit Pro subscription.' };
        startingRef.current = false;
        return;
      }

      const currentGhostCfg: GhostPacerConfig = {
        mode: ghostMode,
        targetLapSeconds: config?.ghostTargetLapSeconds,
        prLapSeconds: config?.prLapSeconds,
        negativeSplitFactor: config?.negativeSplitFactor,
      };
      setGhostConfig(currentGhostCfg);
      setGhostState(null);
      lapSplitsRef.current = [];
      setLapSplits([]);
      setCurrentLapElapsedSeconds(0);
      freeUndosUsedRef.current = 0;
      setFreeUndosUsed(0);
      const startNow = Date.now();
      lastLapTsRef.current = startNow;
      lastLapStepsRef.current = 0;
      lastLapPathIdxRef.current = 0;

      // Gating check: clamp target laps to configured free limit on Free tier
      const freeLapCap = config?.maxFreeLaps ?? 5;
      let targetLaps = config?.targetLaps ?? (requestedMode === 'indoor' ? DEFAULT_CONFIG.targetLaps : DEFAULT_OUTDOOR_CONFIG.targetLaps);
      if (!isPremium) {
        targetLaps = Math.min(targetLaps, freeLapCap);
      }

      const modifiedConfig = {
        ...config,
        targetLaps,
      };

      setSessionStartTs(startNow);
      setSessionEndTs(null);
      setElapsedSeconds(0);

      try {
        await activateKeepAwakeAsync(KEEP_AWAKE_TAG);
        void ensureNotificationPermission();
        void registerBackgroundTask();

        if (requestedMode === 'indoor') {
          const motion = await startMotionTracker();
          motionHandleRef.current = motion;
          
          if (!disableBleRef.current) {
            try {
              const ble = await startBleScan(
                (obs) => aggregatorRef.current.add(obs),
                (err) => {
                  console.warn('BLE scanning error:', err.message);
                }
              );
              bleHandleRef.current = ble;
            } catch (bleError) {
              console.log('Bluetooth unavailable, running in BLE-Free MIF Mode:', bleError);
              bleHandleRef.current = null;
            }
          }

          indoorDispatch({
            type: 'start',
            config: modifiedConfig as Partial<DetectorConfig> | undefined,
          });

          tickRef.current = setInterval(() => {
            if (isPausedRef.current) return;
            const motionSnap = motionHandleRef.current?.snapshot();
            if (!motionSnap) return;
            const bleSnap = disableBleRef.current ? new Map<string, number>() : aggregatorRef.current.snapshot();
            indoorDispatch({
              type: 'tick',
              input: {
                now: Date.now(),
                observation: {
                  bleDevices: bleSnap,
                  magneticMagnitude: motionSnap.magneticMagnitude,
                },
                displacementMagnitude: motionSnap.displacementMagnitude,
                displacement: motionSnap.displacement,
                gyroZRate: motionSnap.gyroZRate,
                gyroYaw: motionSnap.gyroYaw,
                steps: motionSnap.steps,
              },
            });
          }, TICK_INTERVAL_MS);
        } else {
          const perm = await ensureLocationPermission();
          if (!perm.foreground) {
            throw new Error(
              'Location permission denied. Outdoor mode needs GPS access.'
            );
          }
          if (!perm.background) {
            console.warn('Background location permission denied. Laps will only count in the foreground.');
          }

          const maxAcc = config?.maxAcceptableAccuracyM ?? DEFAULT_OUTDOOR_CONFIG.maxAcceptableAccuracyM;
          
          // Pre-calculate initial state by merging defaults with modifiedConfig
          const fullConfig = {
            ...DEFAULT_OUTDOOR_CONFIG,
            ...modifiedConfig,
          };
          const startState = createInitialOutdoorState(fullConfig as OutdoorDetectorConfig);
          const calibratedA = prewarmLocation && prewarmLocation.accuracy <= maxAcc
            ? prewarmLocation
            : undefined;
          
          const nextState = outdoorReducer(startState, {
            type: 'start',
            config: fullConfig as Partial<OutdoorDetectorConfig> | undefined,
            calibratedPointA: calibratedA,
          });

          // Save session state to database settings for background task to read
          saveSettingSync('active_outdoor_detector_state', JSON.stringify(nextState));
          saveSettingSync('active_outdoor_gps_path', JSON.stringify([]));
          saveSettingSync('active_outdoor_start_ts', String(startNow));
          saveSettingSync('active_outdoor_paused_ms', '0');
          saveSettingSync('active_outdoor_is_paused', 'false');
          saveSettingSync('active_outdoor_elapsed_seconds', '0');
          saveSettingSync('active_outdoor_lap_splits', JSON.stringify([]));
          saveSettingSync('active_outdoor_last_lap_ts', String(startNow));
          saveSettingSync('active_outdoor_last_lap_path_idx', '0');
          saveSettingSync('active_outdoor_ghost_config', JSON.stringify(currentGhostCfg));
          saveSettingSync('active_outdoor_ghost_state', '');

          // Initialize local state
          outdoorDispatch({
            type: 'sync_state',
            state: nextState,
          });

          // Start background location updates or fallback to watchPositionAsync in tests
          const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
          if (isTesting) {
            if (!locationHandleRef.current) {
              const tracker = await startLocationTracking(
                (point) => {
                  onLocationUpdateRef.current(point);
                },
                (err) => {
                  onLocationErrorRef.current(err);
                }
              );
              locationHandleRef.current = tracker;
            }
          } else {
            await startBackgroundLocationTracking();
          }
        }
      } catch (err) {
        errorRef.current = {
          message: err instanceof Error ? err.message : String(err),
        };
        await teardown();
        indoorDispatch({ type: 'reset' });
        outdoorDispatch({ type: 'reset' });
        setSessionStartTs(null);
        setSessionEndTs(null);
      } finally {
        startingRef.current = false;
      }
    },
    [mode, prewarmLocation, teardown]
  );

  const stop = useCallback(async () => {
    const isRunning = activeState.phase !== 'idle' && activeState.phase !== 'finished';
    if (isRunning) {
      setSessionEndTs(Date.now());
    }
    await teardown();
    await cancelAllNotifications();
    indoorDispatch({ type: 'stop' });
    outdoorDispatch({ type: 'stop' });
  }, [teardown, activeState.phase]);

  const adjustLap = useCallback(
    (delta: 1 | -1, options?: { isPremium?: boolean }): AdjustLapResult => {
      const isRunning = activeState.phase !== 'idle' && activeState.phase !== 'finished';
      if (!isRunning) {
        return { ok: false, reason: 'not_running' };
      }

      const now = Date.now();
      const isPremium = options?.isPremium ?? false;

      if (delta === -1) {
        if (activeState.count <= 0) {
          return { ok: false, reason: 'at_zero' };
        }
        if (!isPremium) {
          if (freeUndosUsedRef.current >= FREE_MAX_LAP_UNDOS_PER_SESSION) {
            return { ok: false, reason: 'free_undo_limit' };
          }
          const lastLapAt = activeState.lastLapAt ?? lastLapTsRef.current;
          if (!lastLapAt || now - lastLapAt > FREE_LAP_UNDO_WINDOW_MS) {
            return { ok: false, reason: 'free_undo_window' };
          }
          freeUndosUsedRef.current += 1;
          setFreeUndosUsed(freeUndosUsedRef.current);
        }

        // Sync haptic/split trackers so the next real lap fires haptic & splits cleanly
        lastHapticCount.current = Math.max(0, activeState.count - 1);
        if (lapSplitsRef.current.length > 0 && lapSplitsRef.current[lapSplitsRef.current.length - 1].lapNumber === activeState.count) {
          lapSplitsRef.current = lapSplitsRef.current.slice(0, -1);
          setLapSplits(lapSplitsRef.current);
        }
      }

      if (mode === 'indoor') {
        indoorDispatch({ type: 'adjust_lap', delta, now });
      } else {
        const nextOutdoor = outdoorReducer(outdoorState, {
          type: 'adjust_lap',
          delta,
          now,
        });
        saveSettingSync('active_outdoor_detector_state', JSON.stringify(nextOutdoor));
        if (delta === -1) {
          saveSettingSync('active_outdoor_lap_splits', JSON.stringify(lapSplitsRef.current));
        }
        outdoorDispatch({ type: 'sync_state', state: nextOutdoor });
      }

      void lapHaptic();
      return { ok: true };
    },
    [activeState.phase, activeState.count, activeState.lastLapAt, mode, outdoorState]
  );

  const reset = useCallback(async () => {
    setSessionStartTs(null);
    setSessionEndTs(null);
    setElapsedSeconds(0);
    setCurrentLapElapsedSeconds(0);
    lapSplitsRef.current = [];
    setLapSplits([]);
    freeUndosUsedRef.current = 0;
    setFreeUndosUsed(0);
    lastLapTsRef.current = null;
    lastLapStepsRef.current = 0;
    lastLapPathIdxRef.current = 0;
    setGhostState(null);
    await teardown();
    await cancelAllNotifications();
    indoorDispatch({ type: 'reset' });
    outdoorDispatch({ type: 'reset' });
  }, [teardown]);

  // Keep a running clock while a session is walking
  useEffect(() => {
    let clockTimer: ReturnType<typeof setInterval> | null = null;
    const isRunning =
      activeState.phase !== 'idle' &&
      activeState.phase !== 'finished';

    if (isRunning && sessionStartTs) {
      clockTimer = setInterval(() => {
        if (!isPausedRef.current) {
          const now = Date.now();
          const elapsed = now - sessionStartTs - totalPausedMsRef.current;
          setElapsedSeconds(Math.floor(elapsed / 1000));
          const lapRef = lastLapTsRef.current ?? sessionStartTs;
          setCurrentLapElapsedSeconds(Math.max(0, Math.floor((now - lapRef) / 1000)));
        }
      }, 1000);
    } else if (activeState.phase === 'idle') {
      setElapsedSeconds(0);
      setCurrentLapElapsedSeconds(0);
    }
    return () => {
      if (clockTimer) clearInterval(clockTimer);
    };
  }, [activeState.phase, sessionStartTs]);

  // After each counted lap (in either mode): zero motion baseline + haptic + Ghost Coach speech.
  // Triggered by `count` change rather than `lastLapAt` so the haptic
  // fires reliably even when consecutive laps share a `Date.now()` value
  // (which happens in tests using fake timers).
  useEffect(() => {
    if (activeState.count > lastHapticCount.current) {
      lastHapticCount.current = activeState.count;
      const isBleFree = 'isBleFree' in activeState && activeState.isBleFree;
      if (mode === 'indoor' && !isBleFree) {
        motionHandleRef.current?.resetBaseline();
      }
      void lapHaptic();

      // Ghost Pacer live delta evaluation & real per-lap split capture
      const now = Date.now();
      const existingSplit = lapSplitsRef.current.find((s) => s.lapNumber === activeState.count);
      const lapDuration = existingSplit
        ? existingSplit.durationSeconds
        : lastLapTsRef.current
        ? Math.max(1, Math.round((now - lastLapTsRef.current) / 1000))
        : (elapsedSeconds || 1);

      if (!existingSplit) {
        lastLapTsRef.current = now;
        setCurrentLapElapsedSeconds(0);

        const cumulativeSteps = mode === 'indoor' ? (activeState as DetectorState).steps || 0 : 0;
        const lapStepsDelta = Math.max(0, cumulativeSteps - lastLapStepsRef.current);
        lastLapStepsRef.current = cumulativeSteps;

        let lapDistanceM = 0;
        if (mode === 'outdoor' && gpsPath.length > 1) {
          const startIdx = Math.max(0, lastLapPathIdxRef.current);
          for (let i = startIdx + 1; i < gpsPath.length; i++) {
            lapDistanceM += haversineDistance(gpsPath[i - 1], gpsPath[i]);
          }
          lastLapPathIdxRef.current = gpsPath.length - 1;
        }

        const newSplit: RecordedLapSplit = {
          lapNumber: activeState.count,
          durationSeconds: lapDuration,
          steps: lapStepsDelta,
          distanceMeters: Number(lapDistanceM.toFixed(1)),
          timestamp: now,
        };
        lapSplitsRef.current = [...lapSplitsRef.current, newSplit];
        setLapSplits(lapSplitsRef.current);
      }

      let coachCueText: string | null = null;
      if (ghostConfig.mode !== 'none') {
        const evalState = evaluateGhostPacer({
          lapNumber: activeState.count,
          lapElapsedSeconds: lapDuration,
          config: ghostConfig,
        });
        setGhostState(evalState);
        coachCueText = evalState.coachCue;
      }

      // Hands-Free Voice Splits (TTS) - Trigger for every completed lap including Lap 1.
      // speakLapCue de-duplicates per session+lap so the background location task and
      // this foreground effect never announce the same lap twice.
      if (voiceCuesEnabled && activeState.count > 0) {
        void speakLapCue({
          sessionId: sessionStartTs,
          lapNumber: activeState.count,
          text: buildLapCueText({
            lapNumber: activeState.count,
            totalElapsedSeconds: elapsedSeconds,
            coachCue: coachCueText,
          }),
        });
      }
    }
  }, [activeState.count, activeState, mode, voiceCuesEnabled, elapsedSeconds, ghostConfig, gpsPath, sessionStartTs]);

  useEffect(() => {
    if (prevPhaseRef.current === 'calibrating' && activeState.phase === 'armed') {
      motionHandleRef.current?.resetBaseline();
    }
    prevPhaseRef.current = activeState.phase;
  }, [activeState.phase]);

  // Target reached: stop sensors, fire success haptic + notification.
  useEffect(() => {
    if (activeState.phase === 'finished') {
      setSessionEndTs(Date.now());
      if (tickRef.current) {
        clearInterval(tickRef.current);
        tickRef.current = null;
      }
      bleHandleRef.current?.stop();
      bleHandleRef.current = null;
      motionHandleRef.current?.stop();
      motionHandleRef.current = null;
      
      // Stop background location updates and clean keys
      void stopBackgroundLocationTracking();
      saveSettingSync('active_outdoor_detector_state', '');
      saveSettingSync('active_outdoor_gps_path', '');
      saveSettingSync('active_outdoor_start_ts', '');
      saveSettingSync('active_outdoor_paused_ms', '');
      saveSettingSync('active_outdoor_is_paused', '');
      saveSettingSync('active_outdoor_elapsed_seconds', '');
      saveSettingSync('active_outdoor_lap_splits', '');
      saveSettingSync('active_outdoor_last_lap_ts', '');
      saveSettingSync('active_outdoor_last_lap_path_idx', '');
      saveSettingSync('active_outdoor_ghost_config', '');
      saveSettingSync('active_outdoor_ghost_state', '');

      const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
      if (locationHandleRef.current && isTesting) {
        void locationHandleRef.current.stop();
        locationHandleRef.current = null;
      }
      aggregatorRef.current.reset();
      deactivateKeepAwake(KEEP_AWAKE_TAG);
      void unregisterBackgroundTask();

      if (!targetNotifiedRef.current) {
        targetNotifiedRef.current = true;
        void targetReachedHaptic();
        void notifyTargetReached(
          activeState.count,
          activeState.config.targetLaps
        );
      }
    }
  }, [activeState.phase, activeState.count, activeState.config.targetLaps]);

  useEffect(() => {
    return () => {
      void teardown({ forceStopGps: true });
    };
  }, [teardown]);

  return {
    mode,
    setMode,
    state: activeState,
    status: activeStatus,
    error: errorRef.current,
    start,
    stop,
    reset,
    defaultIndoorConfig: DEFAULT_CONFIG,
    defaultOutdoorConfig: DEFAULT_OUTDOOR_CONFIG,
    /** Backwards-compat alias for callers that don't care about mode. */
    defaultConfig: mode === 'indoor' ? DEFAULT_CONFIG : DEFAULT_OUTDOOR_CONFIG,
    sessionStartTs,
    sessionEndTs,
    elapsedSeconds,
    prewarmLocation,
    
    // Premium tier states & controllers
    isPaused,
    gpsPath,
    weatherSuggest,
    voiceCuesEnabled,
    setVoiceCuesEnabled: handleSetVoiceCuesEnabled,
    pause,
    resume,

    // Ghost Pacer engine states
    ghostConfig,
    ghostState,
    setGhostConfig,
    lapSplits,
    currentLapElapsedSeconds,
    adjustLap,
    freeUndosUsed,
  };
}
