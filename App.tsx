import { StatusBar } from 'expo-status-bar';
import { useMemo, useState, useEffect, useRef } from 'react';
import {
  Alert,
  Animated,
  AppState,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  Share,
  Linking,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Updates from 'expo-updates';

import { useLapCounter, LapMode } from './src/state/useLapCounter';
import type { DetectorState } from './src/logic/lapDetector';
import { OutdoorDetectorState, GeoPoint, haversineDistance } from './src/logic/outdoorLapDetector';
import { useSubscription } from './src/state/useSubscription';
import { getPackagePricingDetails } from './src/services/billing';
import { exportWorkoutFile, generateGPX, generateCSV, ExporterLap } from './src/services/exporter';
import { saveWorkout, getWorkouts, getWorkoutPath, getWorkoutLaps, DBWorkout, getSettingSync, saveSettingSync, deleteWorkout } from './src/services/database';
import WorkoutMap from './src/components/WorkoutMap';
import GhostPacerHUD from './src/components/GhostPacerHUD';
import ShareableLapCard from './src/components/ShareableLapCard';
import StravaConnectModal from './src/components/StravaConnectModal';
import { GhostMode, GhostPacerConfig } from './src/logic/ghostPacer';
import { computeWorkoutAnalytics } from './src/logic/analytics';
import { getPaywallCopy, OnboardingGoal, PaywallTrigger } from './src/logic/paywallCopy';
import {
  uploadWorkoutToStrava,
  isStravaAutoSyncEnabled,
  setStravaAutoSyncEnabled,
  isStravaConnected,
  isWorkoutSyncedToStrava,
  getStravaTokens,
  saveStravaTokens,
  disconnectStrava,
  syncPendingWorkoutsToStrava,
  exchangeStravaAuthCode,
} from './src/services/stravaService';
import { SocialCardData, shareWorkoutStory } from './src/services/shareService';
import { FEATURE_FLAGS } from './src/config/features';
import { maybeRequestStoreReview } from './src/services/storeReview';
import {
  connectAppleHealth,
  disconnectAppleHealth,
  isAppleHealthAutoSyncEnabled,
  isAppleHealthConnected,
  isWorkoutSyncedToAppleHealth,
  setAppleHealthAutoSyncEnabled,
  syncWorkoutToAppleHealth,
} from './src/services/appleHealth';
import {
  endWorkoutLiveActivity,
  isLiveActivityEnabled,
  isLiveActivitySupported,
  setLiveActivityEnabled,
  startWorkoutLiveActivity,
  updateWorkoutLiveActivity,
} from './src/services/liveActivity';

export const APP_VERSION = '1.0.2';
const KEEP_AWAKE_TAG = 'lap-counter-session';
const TICK_INTERVAL_MS = 1000;

/**
 * Calculates estimated calorie burn based on user weight and activity METs.
 * 
 * Formula: Calories = Factor * Weight_lbs * Distance_miles
 * Distance:
 *   - Indoor: (steps * strideLengthMeters) / 1609.34
 *   - Outdoor: gpsDistanceMeters / 1609.34
 * Factor (MET):
 *   - Indoor: cadence <= 130 spm ? 0.57 : 0.72
 *   - Outdoor: speed <= 4.0 mph ? 0.57 : 0.72
 */
export function estimateCalories(params: {
  mode: 'indoor' | 'outdoor';
  steps: number;
  durationSeconds: number;
  weightLbs: number;
  strideLengthMeters: number;
  gpsDistanceMeters?: number; // pre-computed for outdoor
  gpsPath?: GeoPoint[];       // or computed from path
}): number {
  const { mode, steps, durationSeconds, weightLbs, strideLengthMeters } = params;
  if (weightLbs <= 0 || durationSeconds <= 0) return 0;

  let distanceMiles = 0;
  let factor = 0.57; // Default MET factor (walking)

  if (mode === 'indoor') {
    const stride = strideLengthMeters > 0 ? strideLengthMeters : 0.75;
    distanceMiles = (steps * stride) / 1609.34;
    const cadence = durationSeconds > 0 ? (steps * 60) / durationSeconds : 0;
    if (cadence > 130) {
      factor = 0.72; // Running
    }
  } else {
    let distMeters = params.gpsDistanceMeters || 0;
    if (!distMeters && params.gpsPath && params.gpsPath.length > 1) {
      for (let i = 1; i < params.gpsPath.length; i++) {
        distMeters += haversineDistance(params.gpsPath[i - 1], params.gpsPath[i]);
      }
    }
    distanceMiles = distMeters / 1609.34;
    const speedMph = durationSeconds > 0 ? (distanceMiles / (durationSeconds / 3600)) : 0;
    if (speedMph > 4.0) {
      factor = 0.72; // Running/jogging
    }
  }

  return Math.round(factor * weightLbs * distanceMiles);
}

/**
 * Returns a food emoji equivalent representation for calories burned.
 */
export function getCalorieEquivalent(kcal: number): string {
  if (kcal < 100) return '🍏 Apple';
  if (kcal < 200) return '🍌 Banana';
  if (kcal < 300) return '☕ Latte';
  if (kcal < 400) return '🍩 Donut';
  if (kcal < 600) return '🍕 Pizza Slice';
  return '🍔 Burger';
}


const localPricingConfig = require('./pricing.json');

export default function App() {
  const sub = useSubscription();
  const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
  const canSimulateSubscription = (typeof __DEV__ !== 'undefined' && __DEV__) || isTesting;
  const [debugSubTier, setDebugSubTier] = useState<'free' | 'monthly' | 'annual'>('free');
  const effectiveDebugTier = canSimulateSubscription ? debugSubTier : 'free';
  const subTier = effectiveDebugTier !== 'free' ? effectiveDebugTier : sub.subTier;
  const isPremium = subTier === 'monthly' || subTier === 'annual' || isTesting;
  const { buyPackage, restore } = sub;

  const handlePurchase = async (type: 'monthly' | 'annual') => {
    const pkg = sub.packages.find(p => {
      const pId = p.identifier?.toLowerCase() || '';
      const pType = p.packageType?.toString() || '';
      if (type === 'monthly') {
        return pType === 'MONTHLY' || pId.includes('monthly');
      } else {
        return pType === 'ANNUAL' || pId.includes('annual');
      }
    });

    if (pkg) {
      const success = await sub.buyPackage(pkg);
      if (success) {
        setShowPaywall(false);
        Alert.alert('Welcome to Premium!', 'Subscription activated successfully. Thank you!');
      } else {
        Alert.alert('Purchase Failed', 'Unable to complete purchase. Please try again.');
      }
    } else {
      Alert.alert(
        'Store Connection Error',
        'Subscription offerings could not be retrieved from the App Store. Please check your network connection and try again.'
      );
    }
  };

  const [pricingConfig, setPricingConfig] = useState(localPricingConfig);

  const annualPkg = sub.packages.find(p => {
    const pId = p.identifier?.toLowerCase() || '';
    const pType = p.packageType?.toString() || '';
    return pType === 'ANNUAL' || pId.includes('annual') || pId.includes('year');
  });

  const monthlyPkg = sub.packages.find(p => {
    const pId = p.identifier?.toLowerCase() || '';
    const pType = p.packageType?.toString() || '';
    return pType === 'MONTHLY' || pId.includes('monthly') || pId.includes('month');
  });

  const annualPricing = getPackagePricingDetails(
    annualPkg,
    'annual',
    pricingConfig.tiers.annual.priceLabel,
    pricingConfig.tiers.annual.savePercentageLabel
  );

  const monthlyPricing = getPackagePricingDetails(
    monthlyPkg,
    'monthly',
    pricingConfig.tiers.monthly.priceLabel
  );

  useEffect(() => {
    const loadRemotePricing = async () => {
      try {
        const res = await fetch('https://raw.githubusercontent.com/senthilmkm/lap-counter/main/pricing.json');
        if (res.ok) {
          const remoteData = await res.json();
          if (remoteData && remoteData.features) {
            setPricingConfig(remoteData);
          }
        }
      } catch (e) {
        console.warn('Failed to fetch remote pricing.json, using local fallback:', e);
      }
    };
    loadRemotePricing();
  }, []);

  useEffect(() => {
    async function checkAutoUpdates() {
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable) {
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
        }
      } catch (e) {
        // Ignored when running outside production binary or in test mode
      }
    }
    checkAutoUpdates();
  }, []);

  const {
    mode,
    setMode,
    state,
    status,
    error,
    start,
    stop,
    reset,
    defaultConfig,
    sessionStartTs,
    sessionEndTs,
    elapsedSeconds,
    prewarmLocation,
    // Premium tier states
    isPaused,
    gpsPath,
    weatherSuggest,
    voiceCuesEnabled,
    setVoiceCuesEnabled,
    pause,
    resume,
    // Ghost Pacer engine
    ghostConfig,
    ghostState,
    setGhostConfig,
    lapSplits,
    currentLapElapsedSeconds,
    adjustLap,
  } = useLapCounter();

  const [activeTab, setActiveTab] = useState<'workout' | 'history' | 'analytics' | 'settings'>('workout');
  const [showPaywall, setShowPaywall] = useState(false);
  const [paywallTrigger, setPaywallTrigger] = useState<PaywallTrigger>('settings');
  const [selectedPlan, setSelectedPlan] = useState<'annual' | 'monthly'>('annual');
  const [onboardingGoal, setOnboardingGoal] = useState<OnboardingGoal | null>(() => {
    const saved = getSettingSync('onboardingGoal', '');
    if (saved === 'endurance' || saved === 'pace' || saved === 'analytics') return saved;
    return null;
  });

  const openPaywall = (trigger: PaywallTrigger) => {
    setPaywallTrigger(trigger);
    if (!pricingConfig.tiers.annual.enabled && pricingConfig.tiers.monthly.enabled) {
      setSelectedPlan('monthly');
    } else {
      setSelectedPlan('annual');
    }
    setShowPaywall(true);
  };
  const [selectedGhostMode, setSelectedGhostMode] = useState<GhostMode>('none');
  const [targetLapSeconds, setTargetLapSeconds] = useState<number>(90);
  const [targetLapInput, setTargetLapInput] = useState<string>('90');
  const [showSocialCard, setShowSocialCard] = useState(false);
  const [showStravaModal, setShowStravaModal] = useState(false);
  const [socialCardData, setSocialCardData] = useState<SocialCardData | null>(null);
  const [stravaSyncActive, setStravaSyncActive] = useState<boolean>(() => isStravaAutoSyncEnabled());
  const [appleHealthConnected, setAppleHealthConnected] = useState<boolean>(() => isAppleHealthConnected());
  const [appleHealthAutoSync, setAppleHealthAutoSync] = useState<boolean>(() => isAppleHealthAutoSyncEnabled());
  const [appleHealthSyncTick, setAppleHealthSyncTick] = useState(0);
  const [liveActivityOn, setLiveActivityOn] = useState<boolean>(() => isLiveActivityEnabled());
  const liveActivityStartedRef = useRef(false);
  const [targetInput, setTargetInput] = useState(() => {
    const saved = getSettingSync('targetLaps', '');
    if (saved) return saved;
    return isPremium ? String(defaultConfig.targetLaps) : '5';
  });
  const [disableBle, setDisableBle] = useState(() => getSettingSync('disableBle', 'true') === 'true');
  const [debugLogs, setDebugLogs] = useState<string[]>([]);
  
  // Local cache of historical workouts for list tab
  const [historyList, setHistoryList] = useState<DBWorkout[]>([]);
  const [selectedWorkout, setSelectedWorkout] = useState<DBWorkout | null>(null);

  // Track lap times and steps for average cadence/stride calculations
  const [lapTimes, setLapTimes] = useState<number[]>([]);
  const [lapSteps, setLapSteps] = useState<number[]>([]);

  // Calories, mapType, and Achievements states
  const [weightInput, setWeightInput] = useState(() => getSettingSync('userWeight', '150'));
  const [weightUnit, setWeightUnit] = useState<'lbs' | 'kg'>(() => getSettingSync('userWeightUnit', 'lbs') as 'lbs' | 'kg');
  const [weatherUnit, setWeatherUnit] = useState<'celsius' | 'fahrenheit'>(() => getSettingSync('weatherUnit', 'celsius') as 'celsius' | 'fahrenheit');

  // Onboarding wizard (shown once on first install)
  const [showOnboarding, setShowOnboarding] = useState(() => getSettingSync('onboardingDone', 'false') === 'false');
  const onboardingPaywallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (onboardingPaywallTimerRef.current) {
        clearTimeout(onboardingPaywallTimerRef.current);
      }
    };
  }, []);

  // 7-tap debug unlock for Settings tab
  const [settingsTapCount, setSettingsTapCount] = useState(0);
  const [settingsLastTapTime, setSettingsLastTapTime] = useState(0);
  const [showSettingsDebug, setShowSettingsDebug] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [mapType, setMapType] = useState<'standard' | 'satellite'>('standard');
  const [selectedWorkoutPath, setSelectedWorkoutPath] = useState<GeoPoint[]>([]);

  // Personal Records states
  const [recordFastestLap, setRecordFastestLap] = useState(() => parseFloat(getSettingSync('prFastestLap', '999999')));
  const [recordMostLaps, setRecordMostLaps] = useState(() => parseInt(getSettingSync('prMostLaps', '0'), 10));
  const [recordLongestSession, setRecordLongestSession] = useState(() => parseInt(getSettingSync('prLongestSession', '0'), 10));
  const [brokenRecords, setBrokenRecords] = useState<string[]>([]);
  const savedWorkoutIdsRef = useRef<Set<string>>(new Set());

  // Update settings handlers
  const handleWeightInputChange = (val: string) => {
    setWeightInput(val);
  };

  const handleWeightInputBlur = () => {
    saveSettingSync('userWeight', weightInput);
  };

  const handleWeightUnitChange = (val: 'lbs' | 'kg') => {
    setWeightUnit(val);
    saveSettingSync('userWeightUnit', val);
  };

  const handleWeatherUnitChange = (val: 'celsius' | 'fahrenheit') => {
    setWeatherUnit(val);
    saveSettingSync('weatherUnit', val);
  };

  const handleVersionTap = () => {
    const now = Date.now();
    if (now - settingsLastTapTime > 3000) {
      setSettingsTapCount(1);
    } else {
      const newCount = settingsTapCount + 1;
      setSettingsTapCount(newCount);
      if (newCount >= 7) {
        setShowSettingsDebug(true);
        setSettingsTapCount(0);
      }
    }
    setSettingsLastTapTime(now);
  };

  const parsedWeight = useMemo(() => {
    const w = parseFloat(weightInput);
    if (!Number.isFinite(w) || w <= 0) return 150;
    return weightUnit === 'lbs' ? w : w * 2.20462;
  }, [weightInput, weightUnit]);

  // Load coordinates path when details modal is opened
  useEffect(() => {
    if (selectedWorkout && selectedWorkout.mode === 'outdoor') {
      const path = getWorkoutPath(selectedWorkout.id).map((pt) => ({
        latitude: pt.latitude,
        longitude: pt.longitude,
        accuracy: pt.accuracy ?? 0,
      }));
      setSelectedWorkoutPath(path);
    } else {
      setSelectedWorkoutPath([]);
    }
  }, [selectedWorkout]);

  useEffect(() => {
    if (state.phase === 'idle') {
      setLapTimes([]);
      setLapSteps([]);
      setBrokenRecords([]);
      return;
    }
    if (state.count > 0) {
      if (state.count > lapTimes.length) {
        setLapTimes((prev) => [...prev, elapsedSeconds]);
      }
      const currentSteps = mode === 'indoor' ? (state as DetectorState).steps || 0 : 0;
      if (state.count > lapSteps.length) {
        setLapSteps((prev) => [...prev, currentSteps]);
      }
    }
  }, [state.count, state.phase, mode, state, elapsedSeconds, lapTimes.length, lapSteps.length]);

  // Load history from SQLite database on mount or tab focus
  const reloadHistory = () => {
    const logs = getWorkouts();
    setHistoryList(logs);
  };

  useEffect(() => {
    reloadHistory();
  }, [activeTab]);

  // Track phase/lap transitions and keep history log
  const interval10s = Math.floor(elapsedSeconds / 10);
  useEffect(() => {
    if (state.phase === 'idle') {
      setDebugLogs([]);
      return;
    }
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    let msg = `Phase: ${state.phase} | Count: ${state.count}`;
    if (mode === 'indoor') {
      const s = state as DetectorState;
      if (s.lastMagneticDelta !== undefined) {
        msg += ` | MagΔ: ${s.lastMagneticDelta.toFixed(2)} uT | Disp: ${s.lastDisplacementMagnitude.toFixed(2)} m`;
      }
    } else {
      const s = state as OutdoorDetectorState;
      if (s.lastDistanceM !== undefined) {
        msg += ` | Dist: ${s.lastDistanceM.toFixed(1)} m | Acc: ${Number.isFinite(s.lastAccuracyM) ? s.lastAccuracyM.toFixed(1) : '—'} m`;
      }
    }
    const fullMsg = `[${time}] ${msg}`;
    setDebugLogs(prev => {
      if (prev.length > 0 && prev[0].substring(11) === fullMsg.substring(11)) {
        return prev;
      }
      return [fullMsg, ...prev].slice(0, 15);
    });
  }, [state.phase, state.count, mode, interval10s, state]);

  const target = state.config.targetLaps;
  const isSetup = state.phase === 'idle';
  const isFinished = state.phase === 'finished';
  const isRunning = !isSetup && !isFinished;

  const progressPct = useMemo(() => {
    if (target <= 0) return 0;
    return Math.min(1, state.count / target);
  }, [state.count, target]);

  // Active workout stats calculations
  const currentSessionDistanceMeters = useMemo(() => {
    if (mode !== 'outdoor' || gpsPath.length < 2) return 0;
    let dist = 0;
    for (let i = 1; i < gpsPath.length; i++) {
      dist += haversineDistance(gpsPath[i - 1], gpsPath[i]);
    }
    return dist;
  }, [gpsPath, mode]);

  const currentSessionDistanceMiles = useMemo(() => {
    return currentSessionDistanceMeters / 1609.34;
  }, [currentSessionDistanceMeters]);

  const currentSessionCalories = useMemo(() => {
    return estimateCalories({
      mode,
      steps: mode === 'indoor' ? (state as DetectorState).steps || 0 : 0,
      durationSeconds: elapsedSeconds || 1,
      weightLbs: parsedWeight,
      strideLengthMeters: 0.75,
      gpsDistanceMeters: currentSessionDistanceMeters,
    });
  }, [mode, state, elapsedSeconds, parsedWeight, currentSessionDistanceMeters]);

  // Text summary sharing
  const handleTextShare = async (workout: DBWorkout) => {
    try {
      const duration = Math.round((workout.endTime - workout.startTime) / 1000);
      let distStr = '';
      let stepsStr = '';
      let cals = 0;

      if (workout.mode === 'indoor') {
        stepsStr = `\n• Steps: ${workout.steps} steps`;
        cals = estimateCalories({
          mode: 'indoor',
          steps: workout.steps,
          durationSeconds: duration,
          weightLbs: parsedWeight,
          strideLengthMeters: workout.strideLength,
        });
      } else {
        const path = getWorkoutPath(workout.id).map((pt) => ({
          latitude: pt.latitude,
          longitude: pt.longitude,
          accuracy: pt.accuracy ?? 0,
        }));
        let distMeters = 0;
        for (let i = 1; i < path.length; i++) {
          distMeters += haversineDistance(path[i - 1], path[i]);
        }
        const distMiles = distMeters / 1609.34;
        distStr = `\n• Distance: ${distMiles.toFixed(2)} miles`;
        cals = estimateCalories({
          mode: 'outdoor',
          steps: 0,
          durationSeconds: duration,
          weightLbs: parsedWeight,
          strideLengthMeters: 0,
          gpsDistanceMeters: distMeters,
        });
      }

      const eq = getCalorieEquivalent(cals);
      const text = `⚡ Just completed my workout using Orbit! 🏃\n` +
        `• Mode: ${workout.mode === 'indoor' ? 'Indoor' : 'Outdoor'}\n` +
        `• Laps: ${workout.totalLaps} Laps\n` +
        `• Duration: ${formatDuration(duration)}` +
        `${distStr}${stepsStr}\n` +
        `• Est. Calories: ${cals} kcal (${eq} equivalent!)\n\n` +
        `Tracked with Orbit Pro 🚀`;

      await Share.share({ message: text });
    } catch (e) {
      console.warn('Failed to share workout:', e);
    }
  };

  // Automatically drain offline Strava sync queue on startup and whenever app returns to foreground
  useEffect(() => {
    if (FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && isPremium && stravaSyncActive) {
      syncPendingWorkoutsToStrava(isPremium);
    }
    const sub = AppState.addEventListener('change', (nextAppState) => {
      if (FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && nextAppState === 'active' && isPremium && stravaSyncActive) {
        syncPendingWorkoutsToStrava(isPremium);
      }
    });
    return () => sub.remove();
  }, [isPremium, stravaSyncActive]);

  // Top-level OAuth deep-link listener for Strava authorization returns
  useEffect(() => {
    if (!FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION) return;
    const handleDeepLink = async (event: { url: string }) => {
      if (!event.url || !event.url.includes('strava-callback')) return;
      const codeMatch = event.url.match(/[?&]code=([^&#]+)/);
      const code = codeMatch ? decodeURIComponent(codeMatch[1]) : null;
      if (code) {
        const res = await exchangeStravaAuthCode(code, isPremium);
        if (res.success) {
          setStravaSyncActive(true);
          Alert.alert(
            'Strava Connected! 🚴‍♂️',
            `Successfully authorized with Strava!\nAthlete: ${res.athleteName}\n\nWorkouts will now automatically sync to your Strava feed!`
          );
        }
      }
    };

    const sub = Linking.addEventListener('url', handleDeepLink);
    void Linking.getInitialURL().then((url) => {
      if (url) handleDeepLink({ url });
    });
    return () => sub.remove();
  }, [isPremium]);

  // Save workout to SQLite database when workout completes & evaluate personal records
  useEffect(() => {
    if (isFinished && sessionStartTs) {
      const workoutId = `workout_${sessionStartTs}`;
      if (!savedWorkoutIdsRef.current.has(workoutId) && !historyList.some((w) => w.id === workoutId)) {
        savedWorkoutIdsRef.current.add(workoutId);
        const totalDuration = elapsedSeconds || 1;
        const totalSteps = mode === 'indoor' ? (state as DetectorState).steps || 0 : 0;
        const avgCadence = totalSteps > 0 ? (totalSteps * 60) / totalDuration : 0;
        
        // Estimate average stride length (indoor baseline; outdoor steps are not counted via GPS)
        let estimatedStride = 0;
        if (mode === 'indoor' && totalSteps > 0) {
          estimatedStride = 0.75;
        }

        const item: DBWorkout = {
          id: workoutId,
          startTime: sessionStartTs,
          endTime: sessionEndTs || Date.now(),
          mode,
          totalLaps: state.count,
          steps: totalSteps,
          cadence: avgCadence,
          strideLength: estimatedStride,
          yawDrift: mode === 'indoor' ? (state as DetectorState).lastDisplacementMagnitude || 0 : 0,
        };

        // Evaluate achievements
        const recordsBroken: string[] = [];

        // 1. Most Laps
        if (state.count > recordMostLaps) {
          saveSettingSync('prMostLaps', String(state.count));
          setRecordMostLaps(state.count);
          recordsBroken.push(`Most Laps: ${state.count} laps`);
        }

        // 2. Longest Duration
        if (totalDuration > recordLongestSession) {
          saveSettingSync('prLongestSession', String(totalDuration));
          setRecordLongestSession(totalDuration);
          recordsBroken.push(`Longest Session: ${formatDuration(totalDuration)}`);
        }

        // 3. Fastest Lap (prefer real captured lapSplits, fallback to lapTimes)
        let minLapDuration = 999999;
        if (lapSplits.length > 0) {
          for (const s of lapSplits) {
            if (s.durationSeconds > 0 && s.durationSeconds < minLapDuration) {
              minLapDuration = s.durationSeconds;
            }
          }
        } else if (lapTimes.length > 0) {
          let prevTime = 0;
          for (const t of lapTimes) {
            const lapDuration = t - prevTime;
            if (lapDuration > 0 && lapDuration < minLapDuration) {
              minLapDuration = lapDuration;
            }
            prevTime = t;
          }
        }
        if (minLapDuration < 999999 && minLapDuration < recordFastestLap) {
          saveSettingSync('prFastestLap', String(minLapDuration));
          setRecordFastestLap(minLapDuration);
          recordsBroken.push(`Fastest Lap: ${formatDuration(minLapDuration)}`);
        }

        if (recordsBroken.length > 0) {
          setBrokenRecords(recordsBroken);
        } else {
          setBrokenRecords([]);
        }

        saveWorkout(item, gpsPath, lapSplits).then(async () => {
          // Increment monotonic lifetime completed workouts counter (never decremented on delete)
          const prevLifetime = parseInt(getSettingSync('lifetime_completed_workouts', '0'), 10);
          const nextLifetime = (Number.isFinite(prevLifetime) ? prevLifetime : 0) + 1;
          saveSettingSync('lifetime_completed_workouts', String(nextLifetime));

          reloadHistory();
          // Auto-Sync to Apple Health (iOS Pro)
          if (Platform.OS === 'ios' && isPremium && appleHealthConnected && appleHealthAutoSync) {
            const distM =
              mode === 'outdoor'
                ? currentSessionDistanceMeters
                : totalSteps * (estimatedStride || 0.75);
            const healthRes = await syncWorkoutToAppleHealth({
              workout: item,
              calories: currentSessionCalories,
              distanceMeters: distM,
            });
            if (healthRes.ok) {
              setAppleHealthSyncTick((t) => t + 1);
            }
          }
          // Auto-Sync to Strava if enabled, feature active, and Pro active
          if (FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && isPremium && stravaSyncActive) {
            const stravaRes = await uploadWorkoutToStrava(item, gpsPath, isPremium);
            if (stravaRes.success) {
              Alert.alert('Strava Auto-Sync', 'Workout successfully synced to your Strava activity feed! 🚴‍♂️');
            }
          }
        });
      }
    }
  }, [isFinished, sessionStartTs, sessionEndTs, mode, state, gpsPath, historyList, elapsedSeconds, recordMostLaps, recordLongestSession, recordFastestLap, lapTimes, lapSplits, isPremium, stravaSyncActive, appleHealthConnected, appleHealthAutoSync, currentSessionDistanceMeters, currentSessionCalories]);

  const onStart = async () => {
    saveSettingSync('userWeight', weightInput);
    saveSettingSync('targetLaps', targetInput);
    const parsed = parseInt(targetInput, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      Alert.alert('Invalid lap count', 'Please enter a positive whole number.');
      return;
    }
    
    // Gating check: Enforce lifetime free workouts quota (non-resettable even if history is deleted)
    const maxFreeWorkouts = pricingConfig.features.maxFreeWorkouts ?? 5;
    if (!isPremium && pricingConfig.features.paywallEnabled && maxFreeWorkouts > 0) {
      const lifetimeDone = parseInt(getSettingSync('lifetime_completed_workouts', '0'), 10);
      const effectiveCompleted = Math.max(
        Number.isFinite(lifetimeDone) ? lifetimeDone : 0,
        historyList.length
      );
      if (effectiveCompleted >= maxFreeWorkouts) {
        openPaywall('workout_limit');
        return;
      }
    }

    // Gating check: Restrict target laps to max limits for Free tier users (both indoor and outdoor modes)
    if (!isPremium && pricingConfig.features.paywallEnabled && parsed > pricingConfig.features.maxFreeLaps) {
      openPaywall('lap_limit');
      return;
    }

    // Gating check: Restrict outdoor mode entirely if gpsModePremiumGated is enabled
    if (!isPremium && pricingConfig.features.paywallEnabled && mode === 'outdoor' && pricingConfig.features.gpsModePremiumGated) {
      openPaywall('lap_limit');
      return;
    }

    // Gating check: Restrict PR Ghost and Negative Split pacing to Orbit Pro tier
    if (!isPremium && pricingConfig.features.paywallEnabled && (selectedGhostMode === 'pr_ghost' || selectedGhostMode === 'negative_split')) {
      openPaywall('ghost_pacer');
      return;
    }

    const effectiveTargetLapSec = Math.max(5, parseInt(targetLapInput, 10) || targetLapSeconds || 90);
    setTargetLapSeconds(effectiveTargetLapSec);

    const startPayload = {
      mode,
      targetLaps: parsed,
      disableBle,
      isPremium,
      maxFreeLaps: pricingConfig.features.maxFreeLaps,
      voiceCuesEnabled,
      ghostMode: selectedGhostMode,
      ghostTargetLapSeconds: effectiveTargetLapSec,
      prLapSeconds: recordFastestLap < 999999 ? recordFastestLap : effectiveTargetLapSec,
      gpsModePremiumGated: pricingConfig.features.gpsModePremiumGated,
      ghostPacerPremiumGated: pricingConfig.features.ghostPacerPremiumGated,
    };

    const isTesting = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
    if (mode === 'outdoor' && !prewarmLocation && !isTesting) {
      Alert.alert(
        'No GPS Signal',
        'Wait for GPS to lock before starting, otherwise calibration will be offset. Start anyway?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Start Anyway',
            onPress: async () => {
              await start(startPayload);
            },
          },
        ]
      );
      return;
    }
    await start(startPayload);
  };

  const confirmStop = () => {
    Alert.alert(
      'Active Session',
      'You have an active walking session. Are you sure you want to stop?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Confirm', style: 'destructive', onPress: stop },
      ]
    );
  };

  const confirmReset = () => {
    Alert.alert(
      'Active Session',
      'You have an active walking session. Are you sure you want to reset?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Confirm', style: 'destructive', onPress: reset },
      ]
    );
  };

  // iOS Lock Screen & Dynamic Island Live Activity lifecycle
  useEffect(() => {
    if (!isLiveActivitySupported() || !liveActivityOn || isTesting) return;

    const metricLine =
      mode === 'outdoor'
        ? `${currentSessionDistanceMiles.toFixed(2)} mi • ${currentSessionCalories} kcal`
        : `${(state as DetectorState).steps || 0} steps • ${currentSessionCalories} kcal`;

    const ghostLabel =
      ghostState && selectedGhostMode !== 'none'
        ? ghostState.isAhead
          ? `⚡ -${Math.abs(Math.round(ghostState.splitDeltaSeconds))}s Ahead`
          : `🐢 +${Math.abs(Math.round(ghostState.splitDeltaSeconds))}s Behind`
        : undefined;

    const timerStartMs = sessionStartTs
      ? Date.now() - elapsedSeconds * 1000
      : Date.now();

    const payload = {
      laps: state.count,
      targetLaps: target,
      mode,
      isPaused,
      isFinished,
      timerStartMs,
      ghostLabel,
      metricLine,
    };

    if (isRunning) {
      if (!liveActivityStartedRef.current) {
        liveActivityStartedRef.current = true;
        void startWorkoutLiveActivity(payload);
      } else {
        void updateWorkoutLiveActivity(payload);
      }
    } else if (isFinished && liveActivityStartedRef.current) {
      liveActivityStartedRef.current = false;
      void endWorkoutLiveActivity(payload);
    } else if (isSetup && liveActivityStartedRef.current) {
      liveActivityStartedRef.current = false;
      void endWorkoutLiveActivity();
    }
  }, [
    isRunning,
    isFinished,
    isSetup,
    state.count,
    target,
    mode,
    isPaused,
    liveActivityOn,
    isTesting,
    ghostState,
    selectedGhostMode,
    currentSessionCalories,
    currentSessionDistanceMiles,
    sessionStartTs,
  ]);

  const handleSyncWorkoutToAppleHealth = async (workout: DBWorkout) => {
    if (!isPremium) {
      openPaywall('apple_health');
      return;
    }
    const durSec = Math.max(1, Math.round((workout.endTime - workout.startTime) / 1000));
    let distM = 0;
    if (workout.mode === 'outdoor') {
      const path = getWorkoutPath(workout.id);
      for (let i = 1; i < path.length; i++) {
        distM += haversineDistance(
          { latitude: path[i - 1].latitude, longitude: path[i - 1].longitude, accuracy: path[i - 1].accuracy ?? 0 },
          { latitude: path[i].latitude, longitude: path[i].longitude, accuracy: path[i].accuracy ?? 0 }
        );
      }
    } else {
      distM = workout.steps * (workout.strideLength > 0 ? workout.strideLength : 0.75);
    }
    const cals = estimateCalories({
      mode: workout.mode,
      steps: workout.steps,
      durationSeconds: durSec,
      weightLbs: parsedWeight,
      strideLengthMeters: workout.strideLength,
      gpsDistanceMeters: workout.mode === 'outdoor' ? distM : undefined,
    });
    const res = await syncWorkoutToAppleHealth({
      workout,
      calories: cals,
      distanceMeters: distM,
    });
    if (res.ok) {
      setAppleHealthConnected(isAppleHealthConnected());
      setAppleHealthAutoSync(isAppleHealthAutoSyncEnabled());
      setAppleHealthSyncTick((t) => t + 1);
      Alert.alert(
        '❤️ Saved to Apple Health',
        res.alreadySynced
          ? 'This workout is already synced to Apple Health.'
          : 'Workout, distance, and active calories have been saved to Apple Health!'
      );
    } else {
      Alert.alert('Apple Health', res.error || 'Unable to save workout to Apple Health.');
    }
  };

  // Trigger alert once user completes all laps; on dismiss, politely ask for a
  // store rating (only from the 2nd completed workout, once per version).
  useEffect(() => {
    if (isFinished) {
      Alert.alert(
        '🎉 Session Complete!',
        `Congratulations! You completed all ${state.count} of ${target} laps. Nice work!`,
        [
          {
            text: 'Great!',
            onPress: () => {
              void maybeRequestStoreReview(APP_VERSION);
            },
          },
        ]
      );
    }
  }, [isFinished, target, state.count]);

  const handleExportCSV = async (workout: DBWorkout) => {
    const rawPath = getWorkoutPath(workout.id);
    const savedLaps = getWorkoutLaps(workout.id);
    const laps: ExporterLap[] = [];

    if (savedLaps.length > 0) {
      for (const s of savedLaps) {
        if (workout.mode === 'outdoor') {
          laps.push({
            lapNumber: s.lapNumber,
            durationSeconds: Math.round(s.durationSeconds),
            steps: 0,
            cadence: 0,
            distanceMeters: s.distanceMeters > 0 ? s.distanceMeters : undefined,
          });
        } else {
          const lapCadence = s.durationSeconds > 0 && s.steps > 0 ? (s.steps * 60) / s.durationSeconds : workout.cadence;
          laps.push({
            lapNumber: s.lapNumber,
            durationSeconds: Math.round(s.durationSeconds),
            steps: s.steps,
            cadence: lapCadence,
            yawDrift: workout.totalLaps > 0 ? workout.yawDrift / workout.totalLaps : undefined,
          });
        }
      }
    } else {
      // Legacy fallback for workouts recorded before per-lap splits were persisted
      let totalGpsDistM = 0;
      if (workout.mode === 'outdoor' && rawPath.length > 1) {
        for (let i = 1; i < rawPath.length; i++) {
          totalGpsDistM += haversineDistance(
            { latitude: rawPath[i - 1].latitude, longitude: rawPath[i - 1].longitude, accuracy: rawPath[i - 1].accuracy ?? 0 },
            { latitude: rawPath[i].latitude, longitude: rawPath[i].longitude, accuracy: rawPath[i].accuracy ?? 0 }
          );
        }
      }

      const safeTotalLaps = Math.max(1, workout.totalLaps);
      for (let i = 1; i <= workout.totalLaps; i++) {
        const dur = Math.round(workout.endTime - workout.startTime) / 1000 / safeTotalLaps;
        if (workout.mode === 'outdoor') {
          laps.push({
            lapNumber: i,
            durationSeconds: Math.round(dur),
            steps: 0,
            cadence: 0,
            distanceMeters: totalGpsDistM > 0 ? totalGpsDistM / safeTotalLaps : undefined,
          });
        } else {
          const st = workout.steps / safeTotalLaps;
          const cad = workout.cadence || 0;
          laps.push({
            lapNumber: i,
            durationSeconds: Math.round(dur),
            steps: Math.round(st),
            cadence: cad,
            yawDrift: workout.yawDrift / safeTotalLaps,
          });
        }
      }
    }

    const content = generateCSV(laps);
    await exportWorkoutFile(`workout_${workout.startTime}.csv`, content);
  };

  const handleExportGPX = async (workout: DBWorkout) => {
    const rawPath = getWorkoutPath(workout.id);
    if (rawPath.length === 0) {
      Alert.alert('No GPS Trail', 'Indoor or beacon sessions do not have GPS coordinates to export.');
      return;
    }
    const content = generateGPX(rawPath, workout.startTime);
    await exportWorkoutFile(`workout_${workout.startTime}.gpx`, content);
  };

  const handleDeleteWorkout = (workout: DBWorkout) => {
    Alert.alert(
      'Delete Workout',
      'Are you sure you want to permanently delete this workout and all its path points?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            const success = deleteWorkout(workout.id);
            if (success) {
              reloadHistory();
              setSelectedWorkout(null);
            } else {
              Alert.alert('Error', 'Failed to delete the workout.');
            }
          },
        },
      ]
    );
  };

  const analytics = useMemo(
    () =>
      computeWorkoutAnalytics(historyList, getWorkoutLaps, {
        mostLaps: recordMostLaps,
        fastestLapSeconds: recordFastestLap,
        longestSessionSeconds: recordLongestSession,
      }),
    [historyList, recordMostLaps, recordFastestLap, recordLongestSession]
  );

  const handleManageSubscription = async () => {
    const url =
      Platform.OS === 'ios'
        ? 'https://apps.apple.com/account/subscriptions'
        : 'https://play.google.com/store/account/subscriptions';
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        'Manage Subscription',
        Platform.OS === 'ios'
          ? 'Open iOS Settings → Apple Account → Subscriptions to manage or cancel your Orbit Pro plan.'
          : 'Open Google Play Store → Payments & subscriptions → Subscriptions to manage your Orbit Pro plan.'
      );
    }
  };

  const maxFreeWorkouts = pricingConfig.features.maxFreeWorkouts ?? 5;
  const freeWorkoutsRemaining = useMemo(() => {
    if (isPremium || maxFreeWorkouts <= 0) return maxFreeWorkouts;
    const lifetimeDone = parseInt(getSettingSync('lifetime_completed_workouts', '0'), 10);
    const effectiveCompleted = Math.max(
      Number.isFinite(lifetimeDone) ? lifetimeDone : 0,
      historyList.length
    );
    return Math.max(0, maxFreeWorkouts - effectiveCompleted);
  }, [isPremium, maxFreeWorkouts, historyList.length, state.phase]);

  const paywallCopy = useMemo(
    () =>
      getPaywallCopy(paywallTrigger, {
        maxFreeLaps: pricingConfig.features.maxFreeLaps,
        maxFreeWorkouts: pricingConfig.features.maxFreeWorkouts ?? 5,
        goal: onboardingGoal,
        completedLaps: state.count,
      }),
    [paywallTrigger, pricingConfig.features.maxFreeLaps, pricingConfig.features.maxFreeWorkouts, onboardingGoal, state.count]
  );

  const activePlan: 'annual' | 'monthly' =
    selectedPlan === 'annual' && !pricingConfig.tiers.annual.enabled
      ? 'monthly'
      : selectedPlan === 'monthly' && !pricingConfig.tiers.monthly.enabled
      ? 'annual'
      : selectedPlan;

  const activePlanPricing = activePlan === 'annual' ? annualPricing : monthlyPricing;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="light" />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.flex}
        >
          {/* Main Content Areas */}
          {activeTab === 'workout' && (
            <ScrollView
              contentContainerStyle={styles.scroll}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.title}>Orbit</Text>

              {pricingConfig.announcements.global.show && (
                <View style={styles.announcementBanner}>
                  <Text style={styles.announcementText}>📢 {pricingConfig.announcements.global.message}</Text>
                </View>
              )}

              {!isPremium &&
                pricingConfig.features.paywallEnabled &&
                pricingConfig.announcements.freeTier?.show && (
                  <Pressable
                    onPress={() => openPaywall('banner')}
                    style={styles.freeTrialBanner}
                  >
                    <View style={{ flex: 1, marginRight: 10 }}>
                      <Text style={styles.freeTrialBannerTitle}>👑 Try Orbit Pro Free for 7 Days</Text>
                      <Text style={styles.freeTrialBannerSub}>
                        {pricingConfig.announcements.freeTier.message}
                      </Text>
                    </View>
                    <View style={styles.freeTrialPill}>
                      <Text style={styles.freeTrialPillText}>Try Free →</Text>
                    </View>
                  </Pressable>
                )}

              {subTier === 'monthly' && pricingConfig.announcements.premiumMonthly.show && (
                <View style={[styles.announcementBanner, { backgroundColor: '#3b82f6' }]}>
                  <Text style={styles.announcementText}>✨ {pricingConfig.announcements.premiumMonthly.message}</Text>
                </View>
              )}

              {subTier === 'annual' && pricingConfig.announcements.premiumAnnual.show && (
                <View style={[styles.announcementBanner, { backgroundColor: '#10b981' }]}>
                  <Text style={styles.announcementText}>👑 {pricingConfig.announcements.premiumAnnual.message}</Text>
                </View>
              )}

              {isSetup && (
                <SetupCard
                  mode={mode}
                  onModeChange={setMode}
                  targetInput={targetInput}
                  onChange={setTargetInput}
                  onTargetInputBlur={() => saveSettingSync('targetLaps', targetInput)}
                  onStart={onStart}
                  prewarmLocation={prewarmLocation}
                  weatherSuggest={weatherSuggest}
                  weatherUnit={weatherUnit}
                  isPremium={isPremium}
                  onShowPaywall={() => openPaywall('ghost_pacer')}
                  maxFreeLaps={pricingConfig.features.maxFreeLaps}
                  maxFreeWorkouts={maxFreeWorkouts}
                  freeWorkoutsRemaining={freeWorkoutsRemaining}
                  ghostMode={selectedGhostMode}
                  onGhostModeChange={setSelectedGhostMode}
                  ghostTargetSec={targetLapSeconds}
                  ghostTargetInput={targetLapInput}
                  onGhostTargetInputChange={(v) => {
                    setTargetLapInput(v);
                    const parsedSec = parseInt(v, 10);
                    if (Number.isFinite(parsedSec) && parsedSec > 0) {
                      setTargetLapSeconds(parsedSec);
                    }
                  }}
                  prLapSeconds={recordFastestLap < 999999 ? recordFastestLap : null}
                />
              )}

              {isRunning && (
                <RunningCard
                  mode={mode}
                  count={state.count}
                  target={target}
                  status={status}
                  progressPct={progressPct}
                  onStop={confirmStop}
                  onReset={confirmReset}
                  startTs={sessionStartTs}
                  elapsedSeconds={elapsedSeconds}
                  currentLapElapsedSeconds={currentLapElapsedSeconds}
                  isPaused={isPaused}
                  gpsPath={gpsPath}
                  pointA={mode === 'outdoor' ? (state as OutdoorDetectorState).pointA : null}
                  onPause={pause}
                  onResume={resume}
                  steps={mode === 'indoor' ? (state as DetectorState).steps || 0 : 0}
                  calories={currentSessionCalories}
                  distanceMiles={currentSessionDistanceMiles}
                  mapType={mapType}
                  onMapTypeToggle={() => setMapType(prev => prev === 'standard' ? 'satellite' : 'standard')}
                  ghostMode={selectedGhostMode}
                  ghostState={ghostState}
                  ghostConfig={ghostConfig}
                  targetLapSeconds={targetLapSeconds}
                  liveActivityActive={isLiveActivitySupported() && liveActivityOn}
                  onAdjustLap={(delta) => {
                    const res = adjustLap(delta, { isPremium });
                    if (!res.ok) {
                      if (res.reason === 'free_undo_limit') {
                        Alert.alert(
                          'Free Undo Limit Reached',
                          'Free sessions allow up to 2 lap undos to fix accidental double-counts. Upgrade to Orbit Pro for unlimited lap adjustments.',
                          [
                            { text: 'OK', style: 'cancel' },
                            { text: 'Upgrade to Pro', onPress: () => openPaywall('lap_limit') },
                          ]
                        );
                      } else if (res.reason === 'free_undo_window') {
                        Alert.alert(
                          'Undo Window Expired',
                          'On the free tier, a lap can only be undone within 30 seconds of being counted. Upgrade to Orbit Pro for unlimited lap edits.',
                          [
                            { text: 'OK', style: 'cancel' },
                            { text: 'Upgrade to Pro', onPress: () => openPaywall('lap_limit') },
                          ]
                        );
                      }
                    }
                  }}
                />
              )}

              {isFinished && (
                <FinishedCard
                  count={state.count}
                  target={target}
                  onReset={reset}
                  startTs={sessionStartTs}
                  endTs={sessionEndTs}
                  elapsedSeconds={elapsedSeconds}
                  steps={mode === 'indoor' ? (state as DetectorState).steps || 0 : 0}
                  isPremium={isPremium}
                  maxFreeLaps={pricingConfig.features.maxFreeLaps}
                  onShowPaywall={() => openPaywall('post_workout')}
                  onExportCSV={() => {
                    const workoutId = `workout_${sessionStartTs}`;
                    const workout = historyList.find((w) => w.id === workoutId);
                    if (workout) handleExportCSV(workout);
                  }}
                  onExportGPX={() => {
                    const workoutId = `workout_${sessionStartTs}`;
                    const workout = historyList.find((w) => w.id === workoutId);
                    if (workout) handleExportGPX(workout);
                  }}
                  mode={mode}
                  calories={currentSessionCalories}
                  distanceMiles={currentSessionDistanceMiles}
                  brokenRecords={brokenRecords}
                  onTextShare={() => {
                    const workoutId = `workout_${sessionStartTs}`;
                    const workout = historyList.find((w) => w.id === workoutId);
                    if (workout) handleTextShare(workout);
                  }}
                  onShowSocialCard={() => {
                    const workoutId = `workout_${sessionStartTs}`;
                    let workout = historyList.find((w) => w.id === workoutId);
                    if (!workout) {
                      const totalStepsNow = mode === 'indoor' ? (state as DetectorState).steps || 0 : 0;
                      const durNow = Math.max(1, elapsedSeconds);
                      workout = {
                        id: workoutId,
                        startTime: sessionStartTs || Date.now(),
                        endTime: sessionEndTs || Date.now(),
                        mode,
                        totalLaps: state.count,
                        steps: totalStepsNow,
                        cadence: totalStepsNow > 0 ? (totalStepsNow * 60) / durNow : 0,
                        strideLength: totalStepsNow > 0 ? 0.75 : 0,
                        yawDrift: 0,
                      };
                    }
                    const durSec = Math.max(1, elapsedSeconds);
                    const splits: number[] = [];
                    if (lapSplits.length > 0) {
                      for (const s of lapSplits) {
                        splits.push(Math.round(s.durationSeconds));
                      }
                    } else if (lapTimes.length > 0) {
                      let prev = 0;
                      for (const t of lapTimes) {
                        splits.push(t - prev);
                        prev = t;
                      }
                    } else if (state.count > 0) {
                      const avg = Math.round(durSec / state.count);
                      for (let i = 0; i < state.count; i++) splits.push(avg);
                    }
                    setSocialCardData({
                      workout,
                      formattedDuration: formatDuration(durSec),
                      calories: currentSessionCalories,
                      fastestLapFormatted: recordFastestLap < 999999 ? formatDuration(recordFastestLap) : undefined,
                      lapSplits: splits,
                      brokenRecords,
                      distanceMiles: currentSessionDistanceMiles,
                    });
                    setShowSocialCard(true);
                  }}
                  onSyncStrava={async () => {
                    const workoutId = `workout_${sessionStartTs}`;
                    const workout = historyList.find((w) => w.id === workoutId);
                    if (workout) {
                      if (!isPremium) {
                        openPaywall('strava');
                        return;
                      }
                      const rawPath = getWorkoutPath(workout.id);
                      const res = await uploadWorkoutToStrava(workout, rawPath, isPremium);
                      if (res.success) {
                        Alert.alert('Strava Sync', 'Workout successfully uploaded to your Strava feed! 🚴‍♂️');
                      } else if (res.paywallRequired) {
                        openPaywall('strava');
                      } else {
                        Alert.alert('Strava Sync', res.error || 'Failed to upload to Strava.');
                      }
                    }
                  }}
                  isSyncedToAppleHealth={
                    sessionStartTs
                      ? isWorkoutSyncedToAppleHealth(`workout_${sessionStartTs}`) && appleHealthSyncTick >= 0
                      : false
                  }
                  onSyncAppleHealth={async () => {
                    const workoutId = `workout_${sessionStartTs}`;
                    const workout = historyList.find((w) => w.id === workoutId);
                    if (workout) {
                      await handleSyncWorkoutToAppleHealth(workout);
                    } else if (!isPremium) {
                      openPaywall('apple_health');
                    }
                  }}
                />
              )}

              {error && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>⚠ {error.message}</Text>
                </View>
              )}

              {showSettingsDebug &&
                (mode === 'indoor' ? (
                  <IndoorDebugPanel state={state as DetectorState} logs={debugLogs} />
                ) : (
                  <OutdoorDebugPanel state={state as OutdoorDetectorState} logs={debugLogs} />
                ))}
            </ScrollView>
          )}

          {activeTab === 'history' && (
            <ScrollView contentContainerStyle={styles.scroll}>
              <Text style={styles.title}>Workout History</Text>
              
              {historyList.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyText}>No saved workouts yet. Complete your first session to view history logs!</Text>
                </View>
              ) : (
                historyList.map((item, idx) => {
                  // Free tier limit: only show the last 3 workouts
                  if (!isPremium && idx >= 3) return null;
                  
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => setSelectedWorkout(item)}
                      style={styles.workoutItemCard}
                    >
                      <View style={styles.workoutItemHeader}>
                        <Text style={styles.workoutItemDate}>{new Date(item.startTime).toLocaleDateString()} {new Date(item.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          {Platform.OS === 'ios' && isWorkoutSyncedToAppleHealth(item.id) && appleHealthSyncTick >= 0 && (
                            <View style={styles.appleHealthSyncedBadge}>
                              <Text style={styles.appleHealthSyncedBadgeText}>❤️ Health</Text>
                            </View>
                          )}
                          {FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && isWorkoutSyncedToStrava(item.id) && (
                            <View style={styles.stravaSyncedBadge}>
                              <Text style={styles.stravaSyncedBadgeText}>🟠 Strava</Text>
                            </View>
                          )}
                          <Text style={styles.workoutItemMode}>{item.mode === 'indoor' ? '🏠 Indoor' : '🌳 Outdoor'}</Text>
                        </View>
                      </View>
                      <Text style={styles.workoutItemLaps}>{item.totalLaps} Laps Completed</Text>
                      <Text style={styles.workoutItemTime}>Duration: {formatDuration(Math.round((item.endTime - item.startTime) / 1000))}</Text>
                    </Pressable>
                  );
                })
              )}

              {!isPremium && historyList.length > 3 && (
                <Pressable onPress={() => openPaywall('history')} style={styles.historyLockedBanner}>
                  <Text style={styles.historyLockedText}>🔒 Unlock Premium to view all {historyList.length} past sessions</Text>
                </Pressable>
              )}
            </ScrollView>
          )}

          {activeTab === 'analytics' && (
            <ScrollView contentContainerStyle={styles.scroll}>
              <Text style={styles.title}>Analytics</Text>

              {isPremium ? (
                analytics.totalWorkouts === 0 ? (
                  <View style={styles.emptyCard}>
                    <Text style={styles.lockIcon}>📊</Text>
                    <Text style={styles.lockTitle}>No Workout Data Yet</Text>
                    <Text style={styles.emptyText}>
                      Complete your first session to unlock real lap pacing trends, cadence metrics, and personal records here.
                    </Text>
                  </View>
                ) : (
                  <View style={styles.analyticsWrapper}>
                    <View style={styles.card}>
                      <Text style={styles.cardTitle}>Performance Averages</Text>
                      <View style={styles.statsRow}>
                        <View style={styles.statBox}>
                          <Text style={styles.statLabel}>Avg Lap</Text>
                          <Text style={styles.statValue}>
                            {analytics.avgLapSeconds !== null ? formatDuration(analytics.avgLapSeconds) : '—'}
                          </Text>
                        </View>
                        <View style={styles.statBox}>
                          <Text style={styles.statLabel}>Avg Cadence</Text>
                          <Text style={styles.statValue}>
                            {analytics.avgCadenceSpm !== null ? `${analytics.avgCadenceSpm} spm` : '—'}
                          </Text>
                        </View>
                        <View style={styles.statBox}>
                          <Text style={styles.statLabel}>Total Laps</Text>
                          <Text style={styles.statValue}>{analytics.totalLaps}</Text>
                        </View>
                      </View>
                      <View style={[styles.statsRow, { marginTop: 10 }]}>
                        <View style={styles.statBox}>
                          <Text style={styles.statLabel}>Sessions</Text>
                          <Text style={styles.statValue}>{analytics.totalWorkouts}</Text>
                        </View>
                        <View style={styles.statBox}>
                          <Text style={styles.statLabel}>Total Time</Text>
                          <Text style={styles.statValue}>{formatDuration(analytics.totalDurationSeconds)}</Text>
                        </View>
                        <View style={styles.statBox}>
                          <Text style={styles.statLabel}>Indoor Drift</Text>
                          <Text style={styles.statValue}>
                            {analytics.avgDriftMeters !== null ? `${analytics.avgDriftMeters} m` : '—'}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.card}>
                      <Text style={styles.cardTitle}>Recent Sessions (Laps Completed)</Text>
                      {(() => {
                        const maxLaps = Math.max(1, ...analytics.recentSessions.map((s) => s.laps));
                        return (
                          <View style={styles.chartMockContainer}>
                            {analytics.recentSessions.map((session) => {
                              const barHeight = Math.max(24, Math.round((session.laps / maxLaps) * 100));
                              return (
                                <View key={session.id} style={styles.chartBarCol}>
                                  <View
                                    style={[
                                      styles.chartBar,
                                      {
                                        height: barHeight,
                                        backgroundColor: session.mode === 'outdoor' ? '#10b981' : '#8b5cf6',
                                      },
                                    ]}
                                  >
                                    <Text style={styles.chartBarText}>{session.laps}</Text>
                                  </View>
                                  <Text style={styles.chartBarLabel}>{session.label}</Text>
                                </View>
                              );
                            })}
                          </View>
                        );
                      })()}
                      <Text style={styles.chartMockLegend}>
                        🟣 Indoor ({analytics.indoorCount})   •   🟢 Outdoor ({analytics.outdoorCount})
                      </Text>
                    </View>

                    <View style={styles.card}>
                      <Text style={styles.cardTitle}>🏆 Personal Bests</Text>
                      <View style={styles.summaryTable}>
                        <View style={styles.summaryRow}>
                          <Text style={styles.summaryLabel}>Most Laps</Text>
                          <Text style={styles.summaryValue}>
                            {analytics.bestMostLaps > 0 ? `${analytics.bestMostLaps} laps` : '—'}
                          </Text>
                        </View>
                        <View style={styles.summaryRow}>
                          <Text style={styles.summaryLabel}>Fastest Lap</Text>
                          <Text style={styles.summaryValue}>
                            {analytics.bestFastestLapSeconds !== null
                              ? formatDuration(analytics.bestFastestLapSeconds)
                              : '—'}
                          </Text>
                        </View>
                        <View style={styles.summaryRow}>
                          <Text style={styles.summaryLabel}>Longest Session</Text>
                          <Text style={styles.summaryValue}>
                            {analytics.bestLongestSessionSeconds > 0
                              ? formatDuration(analytics.bestLongestSessionSeconds)
                              : '—'}
                          </Text>
                        </View>
                      </View>
                    </View>
                  </View>
                )
              ) : (
                <View style={styles.lockCard}>
                  <Text style={styles.lockIcon}>🔒</Text>
                  <Text style={styles.lockTitle}>Advanced Analytics Gated</Text>
                  <Text style={styles.lockDescription}>
                    Unlock session trends, real lap pacing averages, cadence biometrics, and personal best tracking.
                  </Text>
                  <Pressable onPress={() => openPaywall('analytics')} style={styles.lockUpgradeBtn}>
                    <Text style={styles.lockUpgradeBtnText}>Unlock Premium</Text>
                  </Pressable>
                </View>
              )}
            </ScrollView>
          )}

          {activeTab === 'settings' && (
            <SettingsScreen
              weightInput={weightInput}
              onWeightInputChange={handleWeightInputChange}
              onWeightInputBlur={handleWeightInputBlur}
              weightUnit={weightUnit}
              onWeightUnitChange={handleWeightUnitChange}
              weatherUnit={weatherUnit}
              onWeatherUnitChange={handleWeatherUnitChange}
              voiceCuesEnabled={voiceCuesEnabled}
              onVoiceCuesChange={setVoiceCuesEnabled}
              disableBle={disableBle}
              onDisableBleChange={(val) => {
                setDisableBle(val);
                saveSettingSync('disableBle', String(val));
              }}
              isPremium={isPremium}
              subTier={subTier}
              onShowPaywall={() => openPaywall('settings')}
              onManageSubscription={handleManageSubscription}
              onVersionTap={handleVersionTap}
              settingsTapCount={settingsTapCount}
              showSettingsDebug={showSettingsDebug}
              debugSubTier={debugSubTier}
              onDebugSubTierChange={(tier) => {
                if (!canSimulateSubscription) return;
                setDebugSubTier(tier);
                sub.setIsPremium(tier !== 'free');
                sub.setSubTier(tier);
              }}
              mode={mode}
              detectorState={state}
              outdoorState={mode === 'outdoor' ? state as OutdoorDetectorState : null}
              debugLogs={debugLogs}
              onShowInfoModal={() => setShowInfoModal(true)}
              stravaAutoSyncActive={stravaSyncActive}
              onStravaAutoSyncToggle={(val) => {
                if (!isPremium) {
                  openPaywall('strava');
                  return;
                }
                if (val && !isStravaConnected()) {
                  setShowStravaModal(true);
                  return;
                }
                setStravaAutoSyncEnabled(val, isPremium);
                setStravaSyncActive(val);
              }}
              onOpenStravaModal={() => {
                if (!isPremium) {
                  openPaywall('strava');
                  return;
                }
                setShowStravaModal(true);
              }}
              appleHealthConnected={appleHealthConnected}
              appleHealthAutoSync={appleHealthAutoSync}
              onConnectAppleHealth={async () => {
                if (!isPremium) {
                  openPaywall('apple_health');
                  return;
                }
                if (appleHealthConnected) {
                  Alert.alert(
                    'Apple Health Connected',
                    'Orbit is connected to Apple Health. Disconnect auto-sync?',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Disconnect',
                        style: 'destructive',
                        onPress: () => {
                          disconnectAppleHealth();
                          setAppleHealthConnected(false);
                          setAppleHealthAutoSync(false);
                        },
                      },
                    ]
                  );
                  return;
                }
                const res = await connectAppleHealth();
                if (res.ok) {
                  setAppleHealthConnected(true);
                  setAppleHealthAutoSync(true);
                  Alert.alert(
                    '❤️ Apple Health Connected!',
                    'Your completed Orbit workouts will now automatically sync to Apple Health and close your Fitness rings.'
                  );
                } else {
                  Alert.alert('Apple Health', res.error || 'Could not connect to Apple Health.');
                }
              }}
              onToggleAppleHealthAutoSync={(val) => {
                if (!isPremium) {
                  openPaywall('apple_health');
                  return;
                }
                setAppleHealthAutoSync(val);
                setAppleHealthAutoSyncEnabled(val);
              }}
              liveActivityEnabled={liveActivityOn}
              onToggleLiveActivity={(val) => {
                setLiveActivityOn(val);
                setLiveActivityEnabled(val);
              }}
            />
          )}

          {/* Accidental Tap Prevention: Only show bottom menu tabs when NOT running a workout */}
          {isSetup && (
            <View style={styles.tabBar}>
              <Pressable
                onPress={() => setActiveTab('workout')}
                style={[styles.tabBarItem, activeTab === 'workout' && styles.tabBarItemActive]}
              >
                <Text style={styles.tabIcon}>⚡</Text>
                <Text style={styles.tabLabel}>Workout</Text>
              </Pressable>

              <Pressable
                onPress={() => setActiveTab('history')}
                style={[styles.tabBarItem, activeTab === 'history' && styles.tabBarItemActive]}
              >
                <Text style={styles.tabIcon}>📂</Text>
                <Text style={styles.tabLabel}>History</Text>
              </Pressable>

              <Pressable
                onPress={() => setActiveTab('analytics')}
                style={[styles.tabBarItem, activeTab === 'analytics' && styles.tabBarItemActive]}
              >
                <Text style={styles.tabIcon}>📈</Text>
                <Text style={styles.tabLabel}>Analytics</Text>
              </Pressable>

              <Pressable
                onPress={() => setActiveTab('settings')}
                style={[styles.tabBarItem, activeTab === 'settings' && styles.tabBarItemActive]}
              >
                <Text style={styles.tabIcon}>⚙️</Text>
                <Text style={styles.tabLabel}>Settings</Text>
              </Pressable>
            </View>
          )}

          {/* Metrics Info & Formulas Modal */}
          <MetricsInfoModal
            visible={showInfoModal}
            onClose={() => setShowInfoModal(false)}
          />

          {/* First-time Onboarding Wizard */}
          <OnboardingWizard
            visible={showOnboarding}
            onComplete={(preferredMode, goal, weight, weightUnit) => {
              if (preferredMode) {
                setMode(preferredMode);
              }
              if (goal) {
                setOnboardingGoal(goal);
                saveSettingSync('onboardingGoal', goal);
              }
              if (weight) {
                setWeightInput(weight);
                saveSettingSync('userWeight', weight);
              }
              if (weightUnit) handleWeightUnitChange(weightUnit);
              saveSettingSync('onboardingDone', 'true');
              setShowOnboarding(false);

              // Present tailored dismissible trial offer right after onboarding for free users.
              // Delay slightly so iOS finishes dismissing the Onboarding <Modal> before presenting Paywall <Modal>.
              if (!isPremium && pricingConfig.features.paywallEnabled) {
                setPaywallTrigger('onboarding');
                setSelectedPlan(pricingConfig.tiers.annual.enabled ? 'annual' : 'monthly');
                if (onboardingPaywallTimerRef.current) {
                  clearTimeout(onboardingPaywallTimerRef.current);
                }
                onboardingPaywallTimerRef.current = setTimeout(() => {
                  setShowPaywall(true);
                }, 380);
              }
            }}
          />

          {/* Premium Paywall Subscription Modal (Sticky CTA Above the Fold) */}
          <Modal
            animationType="slide"
            transparent={true}
            visible={showPaywall}
            onRequestClose={() => setShowPaywall(false)}
          >
            <View style={styles.modalOverlay}>
              <View style={styles.paywallModalContent}>
                <ScrollView
                  style={styles.paywallScrollArea}
                  contentContainerStyle={styles.paywallScrollContent}
                  showsVerticalScrollIndicator={false}
                >
                  <View style={styles.proBadge}>
                    <Text style={styles.proBadgeText}>{paywallCopy.badge}</Text>
                  </View>
                  <Text style={styles.modalTitle}>{paywallCopy.title}</Text>
                  <Text style={styles.modalSubtitle}>{paywallCopy.subtitle}</Text>

                  {/* 4 Crisp Core Pro Benefits (Updated for 1.0.2) */}
                  <View style={styles.benefitsList}>
                    <View style={styles.benefitRow}>
                      <Text style={styles.benefitIcon}>🏃</Text>
                      <View style={styles.benefitTextCol}>
                        <Text style={styles.benefitTitle}>Unlimited Workouts, Laps &amp; Edits</Text>
                        <Text style={styles.benefitItem}>
                          Lift the {maxFreeWorkouts}-workout &amp; {pricingConfig.features.maxFreeLaps}-lap free caps with unlimited +1 / −1 lap corrections.
                        </Text>
                      </View>
                    </View>

                    <View style={styles.benefitRow}>
                      <Text style={styles.benefitIcon}>🎧</Text>
                      <View style={styles.benefitTextCol}>
                        <Text style={styles.benefitTitle}>Ghost Pacer &amp; Locked-Screen Voice Splits</Text>
                        <Text style={styles.benefitItem}>
                          Race your PR or Negative Splits with live spoken cues over music—even with your screen locked.
                        </Text>
                      </View>
                    </View>

                    <View style={styles.benefitRow}>
                      <Text style={styles.benefitIcon}>❤️</Text>
                      <View style={styles.benefitTextCol}>
                        <Text style={styles.benefitTitle}>Apple Health &amp; Fitness Ring Sync</Text>
                        <Text style={styles.benefitItem}>
                          Auto-sync completed workouts, distance, and active calories to close your Apple Fitness rings.
                        </Text>
                      </View>
                    </View>

                    <View style={styles.benefitRow}>
                      <Text style={styles.benefitIcon}>📈</Text>
                      <View style={styles.benefitTextCol}>
                        <Text style={styles.benefitTitle}>Real Analytics, Full History &amp; Exports</Text>
                        <Text style={styles.benefitItem}>
                          Unlock pace trends, all-time Personal Bests, unlimited workout history, and per-lap CSV &amp; GPX exports.
                        </Text>
                      </View>
                    </View>
                  </View>

                  {/* Compact Reassurance Timeline */}
                  <View style={styles.timelineCard}>
                    <Text style={styles.timelineHeader}>How your 7-Day Free Trial works:</Text>

                    <View style={styles.timelineRow}>
                      <View style={styles.timelineDotActive} />
                      <View style={styles.timelineTextCol}>
                        <Text style={styles.timelineStepTitle}>Today: $0.00 Due • Instant Pro Access</Text>
                        <Text style={styles.timelineStepDesc}>Try every Pro feature risk-free for 7 full days.</Text>
                      </View>
                    </View>

                    <View style={styles.timelineConnector} />

                    <View style={styles.timelineRow}>
                      <View style={styles.timelineDot} />
                      <View style={styles.timelineTextCol}>
                        <Text style={styles.timelineStepTitle}>Before Day 7: Cancel Anytime</Text>
                        <Text style={styles.timelineStepDesc}>
                          Cancel at least 24h before Day 7 in Apple Account Subscriptions to pay nothing.
                        </Text>
                      </View>
                    </View>
                  </View>
                </ScrollView>

                {/* Sticky Footer: Always Visible Above the Fold */}
                <View style={styles.paywallStickyFooter}>
                  {/* Side-by-Side Plan Picker */}
                  {(pricingConfig.tiers.annual.enabled || pricingConfig.tiers.monthly.enabled) && (
                    <View style={styles.planSelectorRow}>
                      {pricingConfig.tiers.annual.enabled && (
                        <Pressable
                          onPress={() => setSelectedPlan('annual')}
                          style={[
                            styles.planCard,
                            activePlan === 'annual' && styles.planCardSelected,
                          ]}
                        >
                          <View style={styles.planBestBadge}>
                            <Text style={styles.planBestBadgeText}>
                              {pricingConfig.tiers.annual.savePercentageLabel || 'SAVE 50%'}
                            </Text>
                          </View>
                          <Text style={styles.planCardTitle}>Annual</Text>
                          <Text style={styles.planCardPrice}>{annualPricing.priceLabel}</Text>
                          <Text style={styles.planCardSub}>7 days free</Text>
                        </Pressable>
                      )}

                      {pricingConfig.tiers.monthly.enabled && (
                        <Pressable
                          onPress={() => setSelectedPlan('monthly')}
                          style={[
                            styles.planCard,
                            activePlan === 'monthly' && styles.planCardSelected,
                          ]}
                        >
                          <Text style={styles.planCardTitle}>Monthly</Text>
                          <Text style={styles.planCardPrice}>{monthlyPricing.priceLabel}</Text>
                          <Text style={styles.planCardSub}>7 days free</Text>
                        </Pressable>
                      )}
                    </View>
                  )}

                  {/* Primary Sticky CTA */}
                  <Pressable
                    onPress={() => handlePurchase(activePlan)}
                    style={styles.paywallPrimaryCta}
                  >
                    <Text style={styles.modalBuyBtnText}>{activePlanPricing.title}</Text>
                    <Text style={styles.modalBuyBtnSubtext}>{activePlanPricing.subtext}</Text>
                  </Pressable>

                  <Text style={styles.cancelGuaranteeText}>
                    🛡️ $0.00 due today • Cancel anytime in Apple Settings
                  </Text>

                  <View style={styles.modalRowButtons}>
                    <Pressable
                      onPress={async () => {
                        const success = await sub.restore();
                        if (success) {
                          setShowPaywall(false);
                          Alert.alert('Success', 'Purchases restored successfully!');
                        } else {
                          Alert.alert('Restore Failed', 'No active purchases found to restore.');
                        }
                      }}
                      style={styles.modalRestoreBtn}
                    >
                      <Text style={styles.modalRestoreBtnText}>Restore</Text>
                    </Pressable>
                    <Pressable onPress={() => setShowPaywall(false)} style={styles.modalCloseBtn}>
                      <Text style={styles.modalCloseBtnText}>{paywallCopy.dismissLabel}</Text>
                    </Pressable>
                  </View>

                  <View style={styles.modalFooterLinks}>
                    <Pressable onPress={() => Linking.openURL('https://senthilmkm.github.io/lap-counter/privacy.html')}>
                      <Text style={styles.modalFooterLinkText}>Privacy Policy</Text>
                    </Pressable>
                    <Text style={styles.modalFooterLinkDivider}>•</Text>
                    <Pressable onPress={() => Linking.openURL('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')}>
                      <Text style={styles.modalFooterLinkText}>Terms of Use (EULA)</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            </View>
          </Modal>

          {/* Workout History Item Detail Modal */}
          {selectedWorkout && (
            <Modal
              animationType="fade"
              transparent={true}
              visible={selectedWorkout !== null}
              onRequestClose={() => setSelectedWorkout(null)}
            >
              <View style={styles.modalOverlay}>
                <View style={styles.modalContent}>
                  <ScrollView style={styles.modalScrollView} contentContainerStyle={styles.modalScrollViewContent} showsVerticalScrollIndicator={false}>
                    <Text style={styles.modalTitle}>Workout Summary</Text>
                    <Text style={styles.modalSubtitle}>{new Date(selectedWorkout.startTime).toLocaleString()}</Text>

                    <View style={styles.summaryTable}>
                      <View style={styles.summaryRow}>
                        <Text style={styles.summaryLabel}>Mode</Text>
                        <Text style={styles.summaryValue}>{selectedWorkout.mode === 'indoor' ? '🏠 Indoor' : '🌳 Outdoor'}</Text>
                      </View>
                      <View style={styles.summaryRow}>
                        <Text style={styles.summaryLabel}>Laps Completed</Text>
                        <Text style={styles.summaryValue}>{selectedWorkout.totalLaps}</Text>
                      </View>
                      <View style={styles.summaryRow}>
                        <Text style={styles.summaryLabel}>Total Duration</Text>
                        <Text style={styles.summaryValue}>{formatDuration(Math.round((selectedWorkout.endTime - selectedWorkout.startTime) / 1000))}</Text>
                      </View>
                      {selectedWorkout.mode === 'indoor' ? (
                        <>
                          <View style={styles.summaryRow}>
                            <Text style={styles.summaryLabel}>Total Steps</Text>
                            <Text style={styles.summaryValue}>{selectedWorkout.steps} steps</Text>
                          </View>
                          <View style={styles.summaryRow}>
                            <Text style={styles.summaryLabel}>Est. Calories Burned</Text>
                            <Text style={styles.summaryValue}>
                              {(() => {
                                const cals = estimateCalories({
                                  mode: 'indoor',
                                  steps: selectedWorkout.steps,
                                  durationSeconds: Math.round((selectedWorkout.endTime - selectedWorkout.startTime) / 1000),
                                  weightLbs: parsedWeight,
                                  strideLengthMeters: selectedWorkout.strideLength,
                                });
                                return `${cals} kcal (${getCalorieEquivalent(cals).split(' ')[0]})`;
                              })()}
                            </Text>
                          </View>
                        </>
                      ) : (
                        <>
                          <View style={styles.summaryRow}>
                            <Text style={styles.summaryLabel}>Est. Distance</Text>
                            <Text style={styles.summaryValue}>
                              {(() => {
                                let distM = 0;
                                for (let i = 1; i < selectedWorkoutPath.length; i++) {
                                  distM += haversineDistance(selectedWorkoutPath[i - 1], selectedWorkoutPath[i]);
                                }
                                return (distM / 1609.34).toFixed(2);
                              })()} miles
                            </Text>
                          </View>
                          <View style={styles.summaryRow}>
                            <Text style={styles.summaryLabel}>Est. Calories Burned</Text>
                            <Text style={styles.summaryValue}>
                              {(() => {
                                let distM = 0;
                                for (let i = 1; i < selectedWorkoutPath.length; i++) {
                                  distM += haversineDistance(selectedWorkoutPath[i - 1], selectedWorkoutPath[i]);
                                }
                                const cals = estimateCalories({
                                  mode: 'outdoor',
                                  steps: 0,
                                  durationSeconds: Math.round((selectedWorkout.endTime - selectedWorkout.startTime) / 1000),
                                  weightLbs: parsedWeight,
                                  strideLengthMeters: 0,
                                  gpsDistanceMeters: distM,
                                });
                                return `${cals} kcal (${getCalorieEquivalent(cals).split(' ')[0]})`;
                              })()}
                            </Text>
                          </View>
                        </>
                      )}
                    </View>

                    <View style={styles.card}>
                      <Text style={styles.cardTitle}>Advanced Metrics</Text>
                      {selectedWorkout.mode === 'indoor' ? (
                        <View style={styles.statsRow}>
                          <View style={styles.statBox}>
                            <Text style={styles.statLabel}>Cadence</Text>
                            <Text style={styles.statValue}>
                              {selectedWorkout.cadence > 0 ? `${Math.round(selectedWorkout.cadence)} spm` : '—'}
                            </Text>
                          </View>
                          <View style={styles.statBox}>
                            <Text style={styles.statLabel}>Stride</Text>
                            <Text style={styles.statValue}>
                              {selectedWorkout.strideLength > 0 ? `${selectedWorkout.strideLength.toFixed(2)} m` : '—'}
                            </Text>
                          </View>
                          <View style={styles.statBox}>
                            <Text style={styles.statLabel}>Displ. Drift</Text>
                            <Text style={styles.statValue}>{selectedWorkout.yawDrift.toFixed(1)} m</Text>
                          </View>
                        </View>
                      ) : (
                        <View style={styles.statsRow}>
                          <View style={styles.statBox}>
                            <Text style={styles.statLabel}>Avg Lap</Text>
                            <Text style={styles.statValue}>
                              {selectedWorkout.totalLaps > 0
                                ? formatDuration(
                                    Math.round(
                                      (selectedWorkout.endTime - selectedWorkout.startTime) /
                                        1000 /
                                        selectedWorkout.totalLaps
                                    )
                                  )
                                : '—'}
                            </Text>
                          </View>
                          <View style={styles.statBox}>
                            <Text style={styles.statLabel}>Avg Pace</Text>
                            <Text style={styles.statValue}>
                              {(() => {
                                let distM = 0;
                                for (let i = 1; i < selectedWorkoutPath.length; i++) {
                                  distM += haversineDistance(selectedWorkoutPath[i - 1], selectedWorkoutPath[i]);
                                }
                                const miles = distM / 1609.34;
                                const durSec = Math.round((selectedWorkout.endTime - selectedWorkout.startTime) / 1000);
                                if (miles <= 0.01 || durSec <= 0) return '—';
                                return `${formatDuration(Math.round(durSec / miles))}/mi`;
                              })()}
                            </Text>
                          </View>
                          <View style={styles.statBox}>
                            <Text style={styles.statLabel}>GPS Fixes</Text>
                            <Text style={styles.statValue}>{selectedWorkoutPath.length}</Text>
                          </View>
                        </View>
                      )}
                    </View>

                    {/* Free Viral Social Story Card Share */}
                    <Pressable
                      onPress={() => {
                        const durSec = Math.max(1, Math.round((selectedWorkout.endTime - selectedWorkout.startTime) / 1000));
                        const savedLaps = getWorkoutLaps(selectedWorkout.id);
                        const splits: number[] =
                          savedLaps.length > 0
                            ? savedLaps.map((l) => Math.round(l.durationSeconds))
                            : Array.from(
                                { length: selectedWorkout.totalLaps },
                                () => Math.round(durSec / Math.max(1, selectedWorkout.totalLaps))
                              );

                        let distMiles = 0;
                        if (selectedWorkout.mode === 'outdoor') {
                          let distM = 0;
                          for (let i = 1; i < selectedWorkoutPath.length; i++) {
                            distM += haversineDistance(selectedWorkoutPath[i - 1], selectedWorkoutPath[i]);
                          }
                          distMiles = distM / 1609.34;
                        }

                        const cals = estimateCalories({
                          mode: selectedWorkout.mode,
                          steps: selectedWorkout.steps,
                          durationSeconds: durSec,
                          weightLbs: parsedWeight,
                          strideLengthMeters: selectedWorkout.strideLength,
                          gpsDistanceMeters: selectedWorkout.mode === 'outdoor' ? distMiles * 1609.34 : undefined,
                        });

                        setSocialCardData({
                          workout: selectedWorkout,
                          formattedDuration: formatDuration(durSec),
                          calories: cals,
                          fastestLapFormatted: recordFastestLap < 999999 ? formatDuration(recordFastestLap) : undefined,
                          lapSplits: splits,
                          brokenRecords: [],
                          distanceMiles: distMiles > 0 ? distMiles : undefined,
                        });
                        setShowSocialCard(true);
                      }}
                      style={[styles.exportItemBtn, { backgroundColor: '#8b5cf6', marginTop: 14, width: '100%' }]}
                    >
                      <Text style={styles.exportItemBtnText}>📲 Generate Social Story Card (Free)</Text>
                    </Pressable>

                    {/* Apple Health 1-Tap Sync (iOS) */}
                    {Platform.OS === 'ios' && (
                      <Pressable
                        onPress={async () => {
                          if (!isPremium) {
                            setSelectedWorkout(null);
                            openPaywall('apple_health');
                            return;
                          }
                          await handleSyncWorkoutToAppleHealth(selectedWorkout);
                        }}
                        style={[
                          styles.appleHealthActionBtn,
                          isWorkoutSyncedToAppleHealth(selectedWorkout.id) && styles.appleHealthActionBtnSynced,
                        ]}
                      >
                        <Text style={styles.appleHealthActionBtnText}>
                          {isWorkoutSyncedToAppleHealth(selectedWorkout.id)
                            ? '✓ Saved to Apple Health'
                            : isPremium
                            ? '❤️ Save to Apple Health'
                            : '👑 Sync to Apple Health (Pro)'}
                        </Text>
                      </Pressable>
                    )}

                    {/* Strava 1-Tap Sync Button (Pro Gated) */}
                    {FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && (
                      <Pressable
                        onPress={async () => {
                          if (!isPremium) {
                            setSelectedWorkout(null);
                            openPaywall('strava');
                            return;
                          }
                          const rawPath = getWorkoutPath(selectedWorkout.id);
                          const res = await uploadWorkoutToStrava(selectedWorkout, rawPath, isPremium);
                          if (res.success) {
                            Alert.alert('Strava Sync', 'Workout successfully synced to your Strava activity feed! 🚴‍♂️');
                          } else if (res.paywallRequired) {
                            setSelectedWorkout(null);
                            openPaywall('strava');
                          } else {
                            Alert.alert('Strava Sync', res.error || 'Failed to upload workout to Strava.');
                          }
                        }}
                        style={[styles.exportItemBtn, { backgroundColor: '#fc4c02', marginTop: 8, width: '100%' }]}
                      >
                        <Text style={styles.exportItemBtnText}>
                          {isWorkoutSyncedToStrava(selectedWorkout.id)
                            ? '✓ Synced with Strava (Re-upload)'
                            : (isPremium ? '🟠 Upload to Strava' : '👑 Unlock Strava Cloud Sync')}
                        </Text>
                      </Pressable>
                    )}

                    {isPremium ? (
                      <View style={styles.modalActionExportRow}>
                        <Pressable onPress={() => handleExportCSV(selectedWorkout)} style={styles.exportItemBtn}>
                          <Text style={styles.exportItemBtnText}>CSV Export</Text>
                        </Pressable>
                        {selectedWorkout.mode === 'outdoor' && (
                          <Pressable onPress={() => handleExportGPX(selectedWorkout)} style={[styles.exportItemBtn, { backgroundColor: '#0284c7' }]}>
                            <Text style={styles.exportItemBtnText}>GPX Export</Text>
                          </Pressable>
                        )}
                      </View>
                    ) : (
                      <Pressable
                        onPress={() => {
                          setSelectedWorkout(null);
                          openPaywall('exports');
                        }}
                        style={[styles.completedPaywallBtn, { marginTop: 12, width: '100%' }]}
                      >
                        <Text style={styles.completedPaywallText}>👑 Upgrade to Orbit Pro for GPX/CSV Exports</Text>
                      </Pressable>
                    )}

                    <Pressable onPress={() => setSelectedWorkout(null)} style={[styles.primaryButton, { width: '100%', marginTop: 16 }]}>
                      <Text style={styles.primaryButtonText}>Close Summary</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => handleDeleteWorkout(selectedWorkout)}
                      style={({ pressed }) => [
                        styles.secondaryButton,
                        { flex: 0, width: '100%', marginTop: 8 },
                        pressed && styles.secondaryButtonPressed
                      ]}
                    >
                      <Text style={styles.secondaryButtonText}>🗑️ Delete Workout</Text>
                    </Pressable>
                  </ScrollView>
                </View>
              </View>
            </Modal>
          )}

          {/* Social Story Card Preview & Share Modal */}
          {socialCardData && (
            <ShareableLapCard
              visible={showSocialCard}
              onClose={() => setShowSocialCard(false)}
              data={socialCardData}
            />
          )}

          {/* Strava Connection & OAuth Modal */}
          <StravaConnectModal
            visible={showStravaModal}
            onClose={() => setShowStravaModal(false)}
            isPremium={isPremium}
            onShowPaywall={() => openPaywall('strava')}
            onConnectionChange={(connected) => {
              setStravaSyncActive(connected);
            }}
          />

        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function ModePicker(props: {
  mode: LapMode;
  onChange: (mode: LapMode) => void;
  isPremium: boolean;
  onShowPaywall: () => void;
}) {
  return (
    <View>
      <Text style={styles.modeLabel}>Where will you walk?</Text>
      <View style={styles.modeRow}>
        <ModeOption
          label="Indoor"
          hint="BLE + magnetic"
          selected={props.mode === 'indoor'}
          onPress={() => props.onChange('indoor')}
        />
        <ModeOption
          label="Outdoor"
          hint="GPS"
          selected={props.mode === 'outdoor'}
          onPress={() => props.onChange('outdoor')}
        />
      </View>
    </View>
  );
}

function ModeOption(props: {
  label: string;
  hint: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: props.selected }}
      style={({ pressed }) => [
        styles.modeOption,
        props.selected && styles.modeOptionSelected,
        pressed && styles.modeOptionPressed,
      ]}
    >
      <View style={styles.modeRadio}>
        <View
          style={[
            styles.modeRadioOuter,
            props.selected && styles.modeRadioOuterSelected,
          ]}
        >
          {props.selected && <View style={styles.modeRadioInner} />}
        </View>
        <Text
          style={[
            styles.modeOptionLabel,
            props.selected && styles.modeOptionLabelSelected,
          ]}
        >
          {props.label}
        </Text>
      </View>
      <Text style={styles.modeOptionHint}>{props.hint}</Text>
    </Pressable>
  );
}

function SetupCard(props: {
  mode: LapMode;
  onModeChange: (mode: LapMode) => void;
  targetInput: string;
  onChange: (v: string) => void;
  onTargetInputBlur: () => void;
  onStart: () => void;
  prewarmLocation: GeoPoint | null;
  weatherSuggest: { temp: number; condition: string; code: number } | null;
  weatherUnit: 'celsius' | 'fahrenheit';
  isPremium: boolean;
  onShowPaywall: () => void;
  maxFreeLaps: number;
  maxFreeWorkouts: number;
  freeWorkoutsRemaining: number;
  ghostMode: GhostMode;
  onGhostModeChange: (mode: GhostMode) => void;
  ghostTargetSec: number;
  ghostTargetInput: string;
  onGhostTargetInputChange: (v: string) => void;
  prLapSeconds: number | null;
}) {
  let gpsStatusComponent = null;
  if (props.mode === 'outdoor') {
    const loc = props.prewarmLocation;
    if (!loc) {
      gpsStatusComponent = (
        <View style={styles.gpsBadgeRed}>
          <Text style={styles.gpsBadgeText}>🔴 GPS Signal: Acquiring lock (stand still in an open area)...</Text>
        </View>
      );
    } else if (loc.accuracy > 25) {
      gpsStatusComponent = (
        <View style={styles.gpsBadgeYellow}>
          <Text style={styles.gpsBadgeText}>
            🟡 GPS Signal: Weak (±{loc.accuracy.toFixed(0)}m accuracy) - waiting for better lock...
          </Text>
        </View>
      );
    } else {
      gpsStatusComponent = (
        <View style={styles.gpsBadgeGreen}>
          <Text style={styles.gpsBadgeText}>
            🟢 GPS Signal: Strong (±{loc.accuracy.toFixed(0)}m accuracy) - ready!
          </Text>
        </View>
      );
    }
  }

  return (
    <View style={styles.card}>
      {props.weatherSuggest && (
        <View style={styles.weatherBanner}>
          <Text style={styles.weatherText}>
            ☁️ {props.weatherSuggest.condition}, {(() => {
              const isF = props.weatherUnit === 'fahrenheit';
              const tempVal = isF
                ? Math.round((props.weatherSuggest.temp * 9) / 5 + 32)
                : props.weatherSuggest.temp;
              return `${tempVal}${isF ? '°F' : '°C'}`;
            })()} • 
            {props.weatherSuggest.code >= 51 && props.weatherSuggest.code <= 82
              ? ' Rainy! Indoor Recommended'
              : ' Ideal for Outdoors'}
          </Text>
        </View>
      )}

      {/* SECTION 1: GOAL SETUP */}
      <View style={styles.setupSection}>
        <Text style={styles.setupSectionTitle}>Workout Goal</Text>
        <ModePicker
          mode={props.mode}
          onChange={props.onModeChange}
          isPremium={props.isPremium}
          onShowPaywall={props.onShowPaywall}
        />
        
        <Text style={styles.setupFieldLabel}>How many laps do you want?</Text>
        <TextInput
          value={props.targetInput}
          onChangeText={props.onChange}
          onBlur={props.onTargetInputBlur}
          keyboardType="number-pad"
          style={styles.input}
          placeholder="10"
          placeholderTextColor="#6b7280"
          maxLength={4}
        />
        {!props.isPremium && (
          <Text style={styles.clampedDisclaimer}>
            {props.freeWorkoutsRemaining > 0
              ? `⚠️ Free tier: ${props.freeWorkoutsRemaining} of ${props.maxFreeWorkouts} workouts left (max ${props.maxFreeLaps} laps each). Subscribe for unlimited.`
              : `⚠️ You’ve used all ${props.maxFreeWorkouts} free workouts. Subscribe to Orbit Pro for unlimited workouts & laps.`}
          </Text>
        )}
      </View>

      {/* SECTION 2: GHOST PACER STRATEGY */}
      <View style={styles.setupSection}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.setupSectionTitle}>👻 Ghost Pacer Strategy</Text>
          <Pressable
            onPress={() => Alert.alert(
              'Ghost Pacer Guide',
              'Race against your personal record (PR), a fixed target pace, or negative split strategies.\n\n• Target Pacer (Free): Follow a steady lap target.\n• PR Ghost (👑 Pro): Compete against your best historic lap with live in-ear audio split deltas.\n• Negative Split (👑 Pro): Paces each consecutive lap progressively faster.'
            )}
            style={{ padding: 4 }}
          >
            <Text style={{ fontSize: 16, color: '#38bdf8' }}>ℹ️</Text>
          </Pressable>
        </View>

        <View style={styles.ghostPickerRow}>
          <Pressable
            onPress={() => props.onGhostModeChange('none')}
            style={[styles.ghostOptionBtn, props.ghostMode === 'none' && styles.ghostOptionActive]}
          >
            <Text style={[styles.ghostOptionText, props.ghostMode === 'none' && styles.ghostOptionTextActive]}>Off</Text>
          </Pressable>

          <Pressable
            onPress={() => props.onGhostModeChange('manual_target')}
            style={[styles.ghostOptionBtn, props.ghostMode === 'manual_target' && styles.ghostOptionActive]}
          >
            <Text style={[styles.ghostOptionText, props.ghostMode === 'manual_target' && styles.ghostOptionTextActive]}>🎯 Target</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              if (!props.isPremium) {
                props.onShowPaywall();
              } else {
                props.onGhostModeChange('pr_ghost');
              }
            }}
            style={[styles.ghostOptionBtn, props.ghostMode === 'pr_ghost' && styles.ghostOptionActive, !props.isPremium && styles.ghostOptionLocked]}
          >
            <Text style={[styles.ghostOptionText, props.ghostMode === 'pr_ghost' && styles.ghostOptionTextActive]}>
              👑 PR Ghost
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              if (!props.isPremium) {
                props.onShowPaywall();
              } else {
                props.onGhostModeChange('negative_split');
              }
            }}
            style={[styles.ghostOptionBtn, props.ghostMode === 'negative_split' && styles.ghostOptionActive, !props.isPremium && styles.ghostOptionLocked]}
          >
            <Text style={[styles.ghostOptionText, props.ghostMode === 'negative_split' && styles.ghostOptionTextActive]}>
              👑 Negative
            </Text>
          </Pressable>
        </View>

        {props.ghostMode === 'pr_ghost' && (
          props.prLapSeconds ? (
            <Text style={styles.ghostHintText}>
              🔥 Racing against your PR: {formatDuration(props.prLapSeconds)}/lap
            </Text>
          ) : (
            <View>
              <Text style={styles.ghostHintText}>
                ℹ️ No PR recorded yet — enter a starter lap target below (your first session will establish your PR):
              </Text>
              <View style={styles.ghostTargetInputRow}>
                <Text style={styles.ghostTargetLabel}>Starter target (sec / lap):</Text>
                <TextInput
                  value={props.ghostTargetInput}
                  onChangeText={props.onGhostTargetInputChange}
                  keyboardType="number-pad"
                  style={styles.ghostInput}
                  placeholder="90"
                  placeholderTextColor="#6b7280"
                  maxLength={4}
                />
              </View>
            </View>
          )
        )}
        {props.ghostMode === 'manual_target' && (
          <View style={styles.ghostTargetInputRow}>
            <Text style={styles.ghostTargetLabel}>Target seconds / lap:</Text>
            <TextInput
              value={props.ghostTargetInput}
              onChangeText={props.onGhostTargetInputChange}
              keyboardType="number-pad"
              style={styles.ghostInput}
              placeholder="90"
              placeholderTextColor="#6b7280"
              maxLength={4}
            />
          </View>
        )}
        {props.ghostMode === 'negative_split' && (
          <View>
            <View style={styles.ghostTargetInputRow}>
              <Text style={styles.ghostTargetLabel}>Lap 1 start target (sec):</Text>
              <TextInput
                value={props.ghostTargetInput}
                onChangeText={props.onGhostTargetInputChange}
                keyboardType="number-pad"
                style={styles.ghostInput}
                placeholder="90"
                placeholderTextColor="#6b7280"
                maxLength={4}
              />
            </View>
            <Text style={styles.ghostHintText}>
              📈 2% faster each lap: Lap 1 {formatDuration(props.ghostTargetSec)} → Lap 2 {formatDuration(Math.round(props.ghostTargetSec * 0.98))} → Lap 3 {formatDuration(Math.round(props.ghostTargetSec * 0.96))}
            </Text>
          </View>
        )}
      </View>

      {gpsStatusComponent}

      <Pressable
        onPress={props.onStart}
        style={({ pressed }) => [
          styles.primaryButton,
          pressed && styles.primaryButtonPressed,
        ]}
      >
        <Text style={styles.primaryButtonText}>▶ Start Workout</Text>
      </Pressable>
      <Text style={styles.helpText}>
        {props.mode === 'indoor'
          ? 'Stand at your starting point before tapping Start. The app calibrates for ~5 seconds, then counts laps using your device\'s sensors.\n\n* Note: For indoor tracking, the app must remain open (foreground) and your screen unlocked.'
          : 'Stand at your starting point before tapping Start. The app locks onto GPS for ~8 seconds, then counts laps each time you return within 15 m of the start.\n\n* Note: Continued use of GPS tracking in the background may significantly decrease battery life.'}
      </Text>
    </View>
  );
}

function formatLocalTime(ts: number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  let hours = d.getHours();
  const minutes = d.getMinutes();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12; // the hour '0' should be '12'
  const minutesStr = minutes < 10 ? '0' + minutes : minutes;
  return `${hours}:${minutesStr} ampm`.replace('ampm', ampm);
}

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mStr = minutes < 10 ? '0' + minutes : String(minutes);
  const sStr = seconds < 10 ? '0' + seconds : String(seconds);
  if (hours > 0) {
    return `${hours}:${mStr}:${sStr}`;
  }
  return `${mStr}:${sStr}`;
}

function RunningCard(props: {
  mode: LapMode;
  count: number;
  target: number;
  status: string;
  progressPct: number;
  onStop: () => void;
  onReset: () => void;
  startTs: number | null;
  elapsedSeconds: number;
  currentLapElapsedSeconds: number;
  isPaused: boolean;
  gpsPath: GeoPoint[];
  pointA: GeoPoint | null;
  onPause: () => void;
  onResume: () => void;
  steps: number;
  calories: number;
  distanceMiles: number;
  mapType: 'standard' | 'satellite';
  onMapTypeToggle: () => void;
  ghostMode?: GhostMode;
  ghostState?: any;
  ghostConfig?: GhostPacerConfig;
  targetLapSeconds?: number;
  liveActivityActive?: boolean;
  onAdjustLap?: (delta: 1 | -1) => void;
}) {
  const walkAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(walkAnim, {
          toValue: 1,
          duration: 1200,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
        Animated.timing(walkAnim, {
          toValue: 0,
          duration: 1200,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      ])
    ).start();
  }, [walkAnim]);

  const walkTranslateX = walkAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-25, 25],
  });

  const walkRotate = walkAnim.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: ['-10deg', '10deg', '-10deg'],
  });

  return (
    <View style={styles.card}>
      <Text style={styles.modeBadge}>
        {props.mode === 'indoor' ? '🏠 Indoor' : '🌳 Outdoor'}
      </Text>
      {props.liveActivityActive && (
        <View style={styles.liveActivityPill}>
          <View style={styles.liveActivityDot} />
          <Text style={styles.liveActivityPillText}>Live on Lock Screen & Dynamic Island</Text>
        </View>
      )}
      <Text style={styles.cardTitle}>Target: {props.target} laps</Text>

      {/* Render Workout Map for Outdoors */}
      {props.mode === 'outdoor' && (
        <WorkoutMap
          gpsPath={props.gpsPath}
          pointA={props.pointA}
          currentLocation={props.gpsPath[props.gpsPath.length - 1] || null}
          mapType={props.mapType}
          onMapTypeToggle={props.onMapTypeToggle}
        />
      )}

      <View style={styles.counterBox}>
        <Text style={styles.counterValue}>{props.count}</Text>
        <View style={styles.counterDivider} />
        <Text style={styles.counterTarget}>/ {props.target}</Text>
      </View>

      <View style={styles.progressBarTrack}>
        <View
          style={[
            styles.progressBarFill,
            { width: `${Math.round(props.progressPct * 100)}%` },
          ]}
        />
      </View>
      <Text style={styles.progressLabel}>
        {Math.round(props.progressPct * 100)}%
      </Text>

      {/* Manual Lap Correction Controls (+1 / -1) */}
      {props.onAdjustLap && (
        <View style={styles.lapAdjustRow}>
          <Pressable
            onPress={() => props.onAdjustLap?.(-1)}
            disabled={props.count <= 0}
            style={[styles.lapAdjustBtn, props.count <= 0 && styles.lapAdjustBtnDisabled]}
          >
            <Text style={styles.lapAdjustBtnText}>−1 Lap</Text>
          </Pressable>
          <Pressable
            onPress={() => props.onAdjustLap?.(1)}
            style={styles.lapAdjustBtn}
          >
            <Text style={styles.lapAdjustBtnText}>+1 Lap</Text>
          </Pressable>
        </View>
      )}

      {/* Ghost Pacer Live HUD */}
      {props.ghostMode && props.ghostMode !== 'none' && (
        <GhostPacerHUD
          ghostMode={props.ghostMode}
          ghostState={props.ghostState}
          ghostConfig={props.ghostConfig}
          lapElapsedSeconds={props.currentLapElapsedSeconds}
          currentLap={props.count}
          targetLapSeconds={props.targetLapSeconds}
        />
      )}

      <View style={styles.statsRow}>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Start Time</Text>
          <Text style={styles.statValue}>{formatLocalTime(props.startTs)}</Text>
        </View>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Time Elapsed</Text>
          <Text style={styles.statValue}>{formatDuration(props.elapsedSeconds)}</Text>
        </View>
      </View>

      {props.mode === 'indoor' ? (
        <View style={[styles.statsRow, { marginTop: 8 }]}>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Steps</Text>
            <Text style={styles.statValue}>{props.steps}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Est. Calories</Text>
            <Text style={styles.statValue}>{props.calories} kcal {getCalorieEquivalent(props.calories).split(' ')[0]}</Text>
          </View>
        </View>
      ) : (
        <View style={[styles.statsRow, { marginTop: 8 }]}>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Distance</Text>
            <Text style={styles.statValue}>{props.distanceMiles.toFixed(2)} mi</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Est. Calories</Text>
            <Text style={styles.statValue}>{props.calories} kcal {getCalorieEquivalent(props.calories).split(' ')[0]}</Text>
          </View>
        </View>
      )}

      <View style={styles.animationContainer}>
        <Animated.Text
          style={[
            styles.walkingIcon,
            { transform: [{ translateX: walkTranslateX }, { rotate: walkRotate }] },
          ]}
        >
          🚶
        </Animated.Text>
      </View>

      <Text style={styles.statusText}>{props.isPaused ? 'Paused' : props.status}</Text>

      {/* Pause/Resume toggler button controls */}
      <View style={styles.row}>
        {props.isPaused ? (
          <Pressable
            onPress={props.onResume}
            style={[styles.primaryButton, { flex: 1, backgroundColor: '#10b981' }]}
          >
            <Text style={[styles.primaryButtonText, { color: '#ffffff' }]}>Resume</Text>
          </Pressable>
        ) : (
          <Pressable
            onPress={props.onPause}
            style={[styles.tertiaryButton, { flex: 1 }]}
          >
            <Text style={styles.tertiaryButtonText}>Pause</Text>
          </Pressable>
        )}
      </View>

      <View style={styles.row}>
        <Pressable
          onPress={props.onStop}
          style={({ pressed }) => [
            styles.secondaryButton,
            pressed && styles.secondaryButtonPressed,
          ]}
        >
          <Text style={styles.secondaryButtonText}>Stop</Text>
        </Pressable>
        <Pressable
          onPress={props.onReset}
          style={({ pressed }) => [
            styles.tertiaryButton,
            pressed && styles.tertiaryButtonPressed,
          ]}
        >
          <Text style={styles.tertiaryButtonText}>Reset</Text>
        </Pressable>
      </View>
    </View>
  );
}

function FinishedCard(props: {
  count: number;
  target: number;
  onReset: () => void;
  startTs: number | null;
  endTs: number | null;
  elapsedSeconds: number;
  steps: number;
  isPremium: boolean;
  maxFreeLaps: number;
  onShowPaywall: () => void;
  onExportCSV: () => void;
  onExportGPX: () => void;
  mode: LapMode;
  calories: number;
  distanceMiles: number;
  brokenRecords: string[];
  onTextShare: () => void;
  onShowSocialCard: () => void;
  onSyncStrava: () => void;
  isSyncedToAppleHealth?: boolean;
  onSyncAppleHealth?: () => void;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.completeBanner}>🎉 Complete!</Text>

      {/* broken records celebration card */}
      {props.brokenRecords.length > 0 && (
        <View style={styles.achievementBox}>
          <Text style={styles.achievementEmoji}>🏆</Text>
          <View style={{ flex: 1 }}>
            <Text style={styles.achievementTitle}>New Personal Record!</Text>
            {props.brokenRecords.map((rec, i) => (
              <Text key={i} style={styles.achievementText}>• {rec}</Text>
            ))}
          </View>
        </View>
      )}

      <View style={styles.counterBox}>
        <Text style={styles.counterValue}>{props.count}</Text>
        <View style={styles.counterDivider} />
        <Text style={styles.counterTarget}>/ {props.target}</Text>
      </View>

      <View style={styles.progressBarTrack}>
        <View style={[styles.progressBarFill, { width: '100%' }]} />
      </View>
      <Text style={styles.progressLabel}>100%</Text>

      <View style={styles.summaryTable}>
        <View style={styles.summaryRow}>
          <Text style={styles.summaryLabel}>Start Time</Text>
          <Text style={styles.summaryValue}>{formatLocalTime(props.startTs)}</Text>
        </View>
        <View style={styles.summaryRow}>
          <Text style={styles.summaryLabel}>End Time</Text>
          <Text style={styles.summaryValue}>{formatLocalTime(props.endTs)}</Text>
        </View>
        <View style={styles.summaryRow}>
          <Text style={styles.summaryLabel}>Total Duration</Text>
          <Text style={styles.summaryValue}>{formatDuration(props.elapsedSeconds)}</Text>
        </View>
        {props.mode === 'indoor' ? (
          <>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Steps</Text>
              <Text style={styles.summaryValue}>{props.steps} steps</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Est. Calories Burned</Text>
              <Text style={styles.summaryValue}>
                {props.calories} kcal ({getCalorieEquivalent(props.calories).split(' ')[0]})
              </Text>
            </View>
          </>
        ) : (
          <>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Distance</Text>
              <Text style={styles.summaryValue}>{props.distanceMiles.toFixed(2)} miles</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Est. Calories Burned</Text>
              <Text style={styles.summaryValue}>
                {props.calories} kcal ({getCalorieEquivalent(props.calories).split(' ')[0]})
              </Text>
            </View>
          </>
        )}
      </View>

      {/* Apple Health 1-Tap Sync (iOS) */}
      {Platform.OS === 'ios' && props.onSyncAppleHealth && (
        <Pressable
          onPress={props.onSyncAppleHealth}
          style={[
            styles.appleHealthActionBtn,
            props.isSyncedToAppleHealth && styles.appleHealthActionBtnSynced,
          ]}
        >
          <Text style={styles.appleHealthActionBtnText}>
            {props.isSyncedToAppleHealth
              ? '✓ Saved to Apple Health Rings'
              : props.isPremium
              ? '❤️ Save to Apple Health'
              : '👑 Save to Apple Health (Pro)'}
          </Text>
        </Pressable>
      )}

      {/* Free Viral Social Story Card Generator */}
      <Pressable
        onPress={props.onShowSocialCard}
        style={[styles.exportBtn, { backgroundColor: '#8b5cf6', marginTop: 12, width: '100%' }]}
      >
        <Text style={styles.exportBtnText}>📲 Generate Social Story Card (Free)</Text>
      </Pressable>

      {/* Strava 1-Tap Cloud Sync (Pro Gated) */}
      {FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && (
        <Pressable
          onPress={props.onSyncStrava}
          style={[styles.exportBtn, { backgroundColor: '#fc4c02', marginTop: 8, width: '100%' }]}
        >
          <Text style={styles.exportBtnText}>{props.isPremium ? '🟠 Upload to Strava' : '👑 Unlock Strava Cloud Sync'}</Text>
        </Pressable>
      )}

      {/* Exporter triggers for premium tier / High-intent post-workout upsell */}
      {props.isPremium ? (
        <View style={styles.row}>
          <Pressable onPress={props.onExportCSV} style={styles.exportBtn}>
            <Text style={styles.exportBtnText}>CSV Export</Text>
          </Pressable>
          <Pressable onPress={props.onExportGPX} style={[styles.exportBtn, { backgroundColor: '#0284c7' }]}>
            <Text style={styles.exportBtnText}>GPX Export</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable onPress={props.onShowPaywall} style={styles.postWorkoutUpsellCard}>
          <Text style={styles.postWorkoutUpsellTitle}>
            {props.count >= props.maxFreeLaps
              ? `🔥 You maxed out the ${props.maxFreeLaps}-lap free limit!`
              : '👑 Ready to Level Up Your Next Workout?'}
          </Text>
          <Text style={styles.postWorkoutUpsellSub}>
            Unlock unlimited laps, real performance analytics, PR Ghost Pacer, and GPX/CSV exports.
          </Text>
          <View style={styles.postWorkoutUpsellBtn}>
            <Text style={styles.postWorkoutUpsellBtnText}>Start 7-Day Free Trial →</Text>
          </View>
        </Pressable>
      )}

      {/* Native Share Workout Summary */}
      <Pressable onPress={props.onTextShare} style={[styles.exportBtn, { backgroundColor: '#0ea5e9', marginTop: 8, width: '100%' }]}>
        <Text style={styles.exportBtnText}>💬 Share Workout Summary Text</Text>
      </Pressable>

      <Pressable
        onPress={props.onReset}
        style={({ pressed }) => [
          styles.primaryButton,
          pressed && styles.primaryButtonPressed,
          { marginTop: 12 }
        ]}
      >
        <Text style={styles.primaryButtonText}>↻ Start Over</Text>
      </Pressable>
    </View>
  );
}

function MetricsInfoModal(props: {
  visible: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      animationType="slide"
      transparent={true}
      visible={props.visible}
      onRequestClose={props.onClose}
    >
      <View style={styles.modalOverlay}>
        <View style={styles.modalContent}>
          <Text style={styles.modalTitle}>Metrics & Formulas</Text>
          <ScrollView style={styles.modalScroll}>
            <View style={styles.infoSection}>
              <Text style={styles.infoSecTitle}>🏃‍♂️ Estimated Calories Burned</Text>
              <Text style={styles.infoSecDesc}>
                We estimate calorie burn using Metabolic Equivalent of Task (MET) factors, adjusted dynamically for walking vs. running pace:
              </Text>
              <Text style={styles.formulaText}>
                Calories = MET_Factor * Weight (lbs) * Distance (miles)
              </Text>
              <Text style={styles.bulletText}>• <Text style={{fontWeight: 'bold'}}>Weight</Text>: Configured in your profile settings (Lbs/Kg).</Text>
              <Text style={styles.bulletText}>• <Text style={{fontWeight: 'bold'}}>MET Factor</Text>: Walking uses <Text style={{fontWeight: 'bold'}}>0.57</Text>. Running uses <Text style={{fontWeight: 'bold'}}>0.72</Text>.</Text>
              <Text style={styles.bulletText}>• <Text style={{fontWeight: 'bold'}}>Pace threshold</Text>: Cadence &le; 130 steps/min (indoor) or speed &le; 4.0 mph (outdoor) counts as walking; faster paces count as running.</Text>
            </View>

            <View style={styles.infoSection}>
              <Text style={styles.infoSecTitle}>📈 Average Cadence</Text>
              <Text style={styles.infoSecDesc}>
                Measured as steps per minute (spm) based on your device accelerometer ticks:
              </Text>
              <Text style={styles.formulaText}>
                Cadence = (Total Steps * 60) / Duration (seconds)
              </Text>
            </View>

            <View style={styles.infoSection}>
              <Text style={styles.infoSecTitle}>📏 Stride Length & Outdoor Pace</Text>
              <Text style={styles.infoSecDesc}>
                Indoors, Orbit estimates distance using a 0.75m baseline stride and accelerometer step count. Outdoors, distance and average pace are measured directly from GPS coordinates.
              </Text>
            </View>

            <View style={styles.infoSection}>
              <Text style={styles.infoSecTitle}>🧭 Displacement / Yaw Drift</Text>
              <Text style={styles.infoSecDesc}>
                Indoor dead-reckoning drift calculates compass deviation by comparing integrated raw gyroscope yaw rotation against accelerometer step acceleration vectors to optimize location resetting.
              </Text>
            </View>

            <View style={styles.infoSection}>
              <Text style={styles.infoSecTitle}>🔋 Battery & Sensor Usage</Text>
              <Text style={styles.infoSecDesc}>
                Outdoors, this app relies on continuous background GPS tracking to count laps accurately. Continued use of GPS running in the background can dramatically decrease battery life. Indoors, sensors operate in a low-power mode to maximize battery efficiency.
              </Text>
            </View>

            {FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && (
              <View style={styles.infoSection}>
                <Text style={styles.infoSecTitle}>💾 Offline Resiliency & Strava Sync</Text>
                <Text style={styles.infoSecDesc}>
                  Every workout session, lap split, and GPS coordinate is saved locally into your device's high-speed SQLite database before any network call. If you train in remote areas, indoor basements, or airplane mode without cellular data:
                </Text>
                <Text style={styles.bulletText}>• <Text style={{fontWeight: 'bold'}}>100% Local Persistence</Text>: No workout is ever lost due to bad internet.</Text>
                <Text style={styles.bulletText}>• <Text style={{fontWeight: 'bold'}}>No Manual Tokens</Text>: Strava sync uses standard secure OAuth authorization with automated background token refreshing.</Text>
                <Text style={styles.bulletText}>• <Text style={{fontWeight: 'bold'}}>1-Tap Delayed Upload</Text>: When you return to Wi-Fi, open History and tap "Upload to Strava" or generate your Social Story Card.</Text>
              </View>
            )}
          </ScrollView>

          <Pressable onPress={props.onClose} style={[styles.primaryButton, { marginTop: 16, width: '100%' }]}>
            <Text style={styles.primaryButtonText}>Got it!</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function IndoorDebugPanel({ state, logs }: { state: DetectorState; logs: string[] }) {
  const modeText = state.isBleFree ? 'Indoor (MIF BLE-Free Mode)' : 'Indoor (Standard)';
  const gyroYawDeg = state.lastGyroYaw !== undefined ? (state.lastGyroYaw * 180) / Math.PI : 0;
  return (
    <View style={styles.debugPanel}>
      <Text style={styles.debugHeader}>Debug · Indoor</Text>
      <DebugRow label="MIF mode" value={modeText} />
      <DebugRow label="phase" value={state.phase} />
      <DebugRow
        label="BLE similarity"
        value={state.isBleFree ? '— (BLE-Free)' : `${state.lastSimilarity.toFixed(3)}  (≥ ${state.config.similarityNearThreshold})`}
      />
      <DebugRow
        label="Magnetic Δ (μT)"
        value={`${state.lastMagneticDelta.toFixed(2)}  (≤ ${state.isBleFree ? '15.00' : state.config.magneticDeltaThreshold.toFixed(2)})`}
      />
      <DebugRow
        label="Displacement (m)"
        value={`${state.lastDisplacementMagnitude.toFixed(2)}  (≤ ${(state.lastDisplacementThreshold ?? (state.isBleFree ? 10.00 : state.config.displacementThreshold)).toFixed(2)})`}
      />
      <DebugRow
        label="Gyro Z-Rate"
        value={state.lastGyroZRate !== undefined ? `${state.lastGyroZRate.toFixed(3)} rad/s` : '0.000 rad/s'}
      />
      <DebugRow
        label="Gyro Yaw"
        value={`${gyroYawDeg.toFixed(1)}°`}
      />
      {logs.length > 0 && (
        <View style={styles.logsBox}>
          <Text style={styles.debugHeader}>Session History Log</Text>
          {logs.map((log, idx) => (
            <Text key={idx} style={styles.logText}>{log}</Text>
          ))}
        </View>
      )}
    </View>
  );
}

function OutdoorDebugPanel({ state, logs }: { state: OutdoorDetectorState; logs: string[] }) {
  return (
    <View style={styles.debugPanel}>
      <Text style={styles.debugHeader}>Debug · Outdoor</Text>
      <DebugRow label="phase" value={state.phase} />
      <DebugRow
        label="distance (m)"
        value={`${state.lastDistanceM.toFixed(1)}  (near ≤ ${state.config.nearRadiusM} / far ≥ ${state.config.farRadiusM})`}
      />
      <DebugRow
        label="GPS accuracy (m)"
        value={Number.isFinite(state.lastAccuracyM)
          ? `${state.lastAccuracyM.toFixed(1)}  (max ${state.config.maxAcceptableAccuracyM})`
          : '— (no fix yet)'}
      />
      <DebugRow
        label="rejected fixes"
        value={String(state.rejectedCount)}
      />
      {state.pointA && (
        <DebugRow
          label="point A"
          value={`${state.pointA.latitude.toFixed(5)}, ${state.pointA.longitude.toFixed(5)}`}
        />
      )}
      {logs.length > 0 && (
        <View style={styles.logsBox}>
          <Text style={styles.debugHeader}>Session History Log</Text>
          {logs.map((log, idx) => (
            <Text key={idx} style={styles.logText}>{log}</Text>
          ))}
        </View>
      )}
    </View>
  );
}

function SettingsScreen(props: {
  weightInput: string;
  onWeightInputChange: (v: string) => void;
  onWeightInputBlur: () => void;
  weightUnit: 'lbs' | 'kg';
  onWeightUnitChange: (v: 'lbs' | 'kg') => void;
  weatherUnit: 'celsius' | 'fahrenheit';
  onWeatherUnitChange: (v: 'celsius' | 'fahrenheit') => void;
  voiceCuesEnabled: boolean;
  onVoiceCuesChange: (v: boolean) => void;
  disableBle: boolean;
  onDisableBleChange: (v: boolean) => void;
  isPremium: boolean;
  subTier: string;
  onShowPaywall: () => void;
  onManageSubscription: () => void;
  onVersionTap: () => void;
  settingsTapCount: number;
  showSettingsDebug: boolean;
  debugSubTier: 'free' | 'monthly' | 'annual';
  onDebugSubTierChange: (tier: 'free' | 'monthly' | 'annual') => void;
  mode: string;
  detectorState: any;
  outdoorState: OutdoorDetectorState | null;
  debugLogs: string[];
  onShowInfoModal: () => void;
  stravaAutoSyncActive: boolean;
  onStravaAutoSyncToggle: (v: boolean) => void;
  onOpenStravaModal: () => void;
  appleHealthConnected: boolean;
  appleHealthAutoSync: boolean;
  onConnectAppleHealth: () => void;
  onToggleAppleHealthAutoSync: (v: boolean) => void;
  liveActivityEnabled: boolean;
  onToggleLiveActivity: (v: boolean) => void;
}) {
  const appVersion = APP_VERSION;
  const subLabel = props.subTier === 'annual' ? '👑 Orbit Pro (Annual)'
    : props.subTier === 'monthly' ? '⭐ Orbit Pro (Monthly)'
    : '🆓 Free Tier';

  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <Text style={styles.title}>Settings</Text>

      {/* BODY PROFILE */}
      <View style={styles.card}>
        <Text style={styles.settingsSectionTitle}>👤 Body Profile</Text>
        <Text style={styles.settingsDescription}>Used to estimate accurate calorie burn during workouts.</Text>
        <View style={styles.weightRow}>
          <View style={styles.weightInputBox}>
            <Text style={styles.inputLabel}>Weight</Text>
            <TextInput
              value={props.weightInput}
              onChangeText={props.onWeightInputChange}
              onBlur={props.onWeightInputBlur}
              keyboardType="decimal-pad"
              style={styles.weightTextInput}
              placeholder="150"
              placeholderTextColor="#6b7280"
              maxLength={4}
            />
          </View>
          <View style={styles.weightUnitBox}>
            <Text style={styles.inputLabel}>Unit</Text>
            <View style={styles.unitToggleRow}>
              <Pressable
                onPress={() => props.onWeightUnitChange('lbs')}
                style={[styles.unitToggleBtn, props.weightUnit === 'lbs' && styles.unitToggleBtnActive]}
              >
                <Text style={[styles.unitToggleText, props.weightUnit === 'lbs' && styles.unitToggleTextActive]}>Lbs</Text>
              </Pressable>
              <Pressable
                onPress={() => props.onWeightUnitChange('kg')}
                style={[styles.unitToggleBtn, props.weightUnit === 'kg' && styles.unitToggleBtnActive]}
              >
                <Text style={[styles.unitToggleText, props.weightUnit === 'kg' && styles.unitToggleTextActive]}>Kg</Text>
              </Pressable>
            </View>
          </View>
        </View>
        <Pressable onPress={props.onShowInfoModal} style={styles.infoLinkBtn}>
          <Text style={styles.infoLinkText}>ℹ️ How is calorie burn calculated?</Text>
        </Pressable>
      </View>

      {/* APPLE HEALTH (iOS) */}
      {Platform.OS === 'ios' && (
        <View style={[styles.card, styles.appleHealthCard]}>
          <View style={styles.appleHealthHeaderRow}>
            <View style={styles.appleHealthIconBadge}>
              <Text style={styles.appleHealthIconText}>❤️</Text>
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={styles.settingsSectionTitle}>Apple Health</Text>
                <View style={styles.proPillBadge}>
                  <Text style={styles.proPillText}>PRO</Text>
                </View>
              </View>
              <Text style={styles.settingsDescription}>
                Close your Apple Fitness rings by syncing laps, distance, and active calories automatically.
              </Text>
            </View>
          </View>

          {props.appleHealthConnected && (
            <View style={[styles.toggleRow, { marginTop: 10 }]}>
              <Text style={styles.toggleLabel}>Auto-Sync Completed Workouts</Text>
              <Switch
                value={props.appleHealthAutoSync}
                onValueChange={props.onToggleAppleHealthAutoSync}
                trackColor={{ true: '#f43f5e', false: '#374151' }}
              />
            </View>
          )}

          <Pressable
            onPress={props.onConnectAppleHealth}
            style={[
              styles.appleHealthConnectBtn,
              props.appleHealthConnected && styles.appleHealthConnectBtnConnected,
            ]}
          >
            <Text
              style={[
                styles.appleHealthConnectBtnText,
                props.appleHealthConnected && styles.appleHealthConnectBtnTextConnected,
              ]}
            >
              {props.appleHealthConnected
                ? '✓ Apple Health Connected (Tap to Manage)'
                : props.isPremium
                ? '❤️ Connect Apple Health'
                : '👑 Connect Apple Health (Orbit Pro)'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* CONNECTED APPS & STRAVA */}
      {FEATURE_FLAGS.ENABLE_STRAVA_INTEGRATION && (
        <View style={styles.card}>
          <Text style={styles.settingsSectionTitle}>🔗 Connected Apps & Strava</Text>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1, marginRight: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={styles.toggleLabel}>Strava Auto-Sync</Text>
                <View style={styles.proPillBadge}>
                  <Text style={styles.proPillText}>PRO</Text>
                </View>
                <Pressable
                  onPress={() => Alert.alert(
                    'Strava Cloud Sync & Offline Guide',
                    '• Zero Token Entry: You never enter manual API keys. Orbit authorizes securely via standard OAuth.\n\n• Secure Local Tokens: Orbit exchanges the authorization code directly with Strava and stores tokens strictly in your on-device local SQLite database.\n\n• Auto-Refresh: Expired tokens are refreshed automatically in the background.\n\n• 100% Offline Resiliency: If you finish a workout without cell service or Wi-Fi, your workout is completely preserved in SQLite. You can upload it anytime with 1 tap from History!'
                  )}
                  style={{ padding: 4 }}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                >
                  <Text style={{ fontSize: 16, color: '#fc4c02' }}>ℹ️</Text>
                </Pressable>
              </View>
              <Text style={styles.settingsDescription}>
                Auto-upload completed sessions and splits to Strava.
              </Text>
            </View>
            <Switch
              value={props.stravaAutoSyncActive}
              onValueChange={props.onStravaAutoSyncToggle}
              trackColor={{ true: '#fc4c02', false: '#374151' }}
            />
          </View>
          <Pressable
            onPress={props.onOpenStravaModal}
            style={{
              marginTop: 12,
              backgroundColor: isStravaConnected() ? 'rgba(16, 185, 129, 0.15)' : 'rgba(252, 76, 2, 0.15)',
              borderWidth: 1,
              borderColor: isStravaConnected() ? '#10b981' : '#fc4c02',
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: 10,
              alignItems: 'center',
            }}
          >
            <Text style={{ color: isStravaConnected() ? '#6ee7b7' : '#fb923c', fontWeight: '700', fontSize: 13 }}>
              {isStravaConnected() ? '✓ Strava Account Connected (Manage / Disconnect)' : '🟠 Connect Strava Account'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* WEATHER UNIT */}
      <View style={styles.card}>
        <Text style={styles.settingsSectionTitle}>🌡️ Weather Unit</Text>
        <Text style={styles.settingsDescription}>Choose how temperature is displayed in the workout weather banner.</Text>
        <View style={[styles.unitToggleRow, { marginTop: 8 }]}>
          <Pressable
            onPress={() => props.onWeatherUnitChange('celsius')}
            style={[styles.unitToggleBtn, props.weatherUnit === 'celsius' && styles.unitToggleBtnActive]}
          >
            <Text style={[styles.unitToggleText, props.weatherUnit === 'celsius' && styles.unitToggleTextActive]}>°C  Celsius</Text>
          </Pressable>
          <Pressable
            onPress={() => props.onWeatherUnitChange('fahrenheit')}
            style={[styles.unitToggleBtn, props.weatherUnit === 'fahrenheit' && styles.unitToggleBtnActive]}
          >
            <Text style={[styles.unitToggleText, props.weatherUnit === 'fahrenheit' && styles.unitToggleTextActive]}>°F  Fahrenheit</Text>
          </Pressable>
        </View>
      </View>

      {/* TRACKING OPTIONS */}
      <View style={styles.card}>
        <Text style={styles.settingsSectionTitle}>🎙️ Tracking Options</Text>
        {Platform.OS === 'ios' && (
          <View style={styles.liveActivitySettingBox}>
            <View style={styles.toggleRow}>
              <View style={{ flex: 1, marginRight: 8 }}>
                <Text style={styles.toggleLabel}>Lock Screen Live Activity</Text>
                <Text style={styles.settingsDescription}>
                  Show live laps, timer, and progress on your Lock Screen & Dynamic Island.
                </Text>
              </View>
              <Switch
                value={props.liveActivityEnabled}
                onValueChange={props.onToggleLiveActivity}
                trackColor={{ true: '#10b981', false: '#374151' }}
              />
            </View>
            <View style={styles.dynamicIslandPreview}>
              <Text style={styles.dynamicIslandIcon}>⚡</Text>
              <Text style={styles.dynamicIslandTitle}>ORBIT</Text>
              <View style={{ flex: 1 }} />
              <Text style={styles.dynamicIslandLaps}>Lap 4 / 10</Text>
            </View>
          </View>
        )}
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Announce Lap Cues (Voice Splits)</Text>
          <Pressable
            onPress={() => props.onVoiceCuesChange(!props.voiceCuesEnabled)}
            style={[styles.customCheckbox, props.voiceCuesEnabled && styles.customCheckboxSelected]}
          >
            {props.voiceCuesEnabled && <Text style={styles.customCheckboxCheck}>✓</Text>}
          </Pressable>
        </View>
        <View style={styles.toggleRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 8 }}>
            <Text style={styles.toggleLabel}>Use BLE Beacons (Indoor)</Text>
            <Pressable
              onPress={() => Alert.alert(
                'BLE Beacons & Setup Guide',
                '• BLE Beacons (Indoor) is an optional helper that integrates nearby Bluetooth beacon signals to make lap detection extremely accurate.\n\nSetup Guide:\n1. Place your beacon at the start/finish line.\n2. Ensure this toggle is ON.\n3. Stand next to the beacon when tapping "Start Workout".\n\nThe app automatically fingerprints the beacon during calibration (no UUID setup required!).'
              )}
              style={{ padding: 6, marginLeft: 4 }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Text style={{ fontSize: 16, color: '#3b82f6' }}>ℹ️</Text>
            </Pressable>
          </View>
          <Switch
            value={!props.disableBle}
            onValueChange={(val) => {
              props.onDisableBleChange(!val);
              if (val) {
                Alert.alert(
                  'BLE Beacon Setup Guide',
                  'To use physical beacons:\n\n1. Place your beacon at the start/finish line.\n2. Stand next to the beacon when you tap "Start Workout".\n\nThe app will automatically detect and fingerprint your beacon during the 5-second calibration phase.'
                );
              }
            }}
            trackColor={{ true: '#10b981', false: '#374151' }}
          />
        </View>
      </View>

      {/* SUBSCRIPTION */}
      <View style={styles.card}>
        <Text style={styles.settingsSectionTitle}>💳 Subscription</Text>
        <View style={styles.settingsSubRow}>
          <Text style={styles.settingsSubLabel}>Current Plan</Text>
          <Text style={styles.settingsSubValue}>{subLabel}</Text>
        </View>
        {!props.isPremium && (
          <Pressable onPress={props.onShowPaywall} style={styles.settingsUpgradeBtn}>
            <Text style={styles.settingsUpgradeBtnText}>👑 Upgrade to Orbit Pro</Text>
          </Pressable>
        )}
        {props.isPremium && (
          <Pressable onPress={props.onManageSubscription} style={[styles.settingsUpgradeBtn, { backgroundColor: 'rgba(16, 185, 129, 0.1)', borderColor: 'rgba(16, 185, 129, 0.3)' }]}>
            <Text style={[styles.settingsUpgradeBtnText, { color: '#10b981' }]}>Manage Subscription</Text>
          </Pressable>
        )}
      </View>

      {/* ABOUT / VERSION */}
      <View style={styles.card}>
        <Text style={styles.settingsSectionTitle}>ℹ️ About</Text>
        <Pressable onPress={props.onVersionTap}>
          <View style={styles.settingsVersionRow}>
            <Text style={styles.settingsVersionLabel}>Version</Text>
            <Text style={styles.settingsVersionValue}>{appVersion}</Text>
          </View>
        </Pressable>
        <Text style={styles.settingsDescription}>Orbit Pro - built for athletes who take their training seriously.</Text>
        <Pressable
          onPress={async () => {
            try {
              Alert.alert('Checking for Updates', 'Connecting to EAS servers...');
              const update = await Updates.checkForUpdateAsync();
              if (update.isAvailable) {
                await Updates.fetchUpdateAsync();
                Alert.alert('Update Downloaded', 'Restarting app to apply latest features...', [
                  { text: 'Restart Now', onPress: () => Updates.reloadAsync() }
                ]);
              } else {
                Alert.alert('Up to Date', 'You are already running the latest version of Orbit.');
              }
            } catch (err: any) {
              Alert.alert('Update Check', err?.message || 'Unable to fetch updates.');
            }
          }}
          style={{
            marginTop: 12,
            backgroundColor: 'rgba(59, 130, 246, 0.15)',
            borderWidth: 1,
            borderColor: '#3b82f6',
            paddingVertical: 10,
            paddingHorizontal: 12,
            borderRadius: 10,
            alignItems: 'center',
          }}
        >
          <Text style={{ color: '#93c5fd', fontWeight: '700', fontSize: 13 }}>🔄 Check for App Updates</Text>
        </Pressable>
      </View>

      {/* LEGAL */}
      <View style={styles.card}>
        <Text style={styles.settingsSectionTitle}>⚖️ Legal</Text>
        <Pressable
          onPress={() => Linking.openURL('https://senthilmkm.github.io/lap-counter/privacy.html')}
          style={styles.settingsLegalRow}
        >
          <Text style={styles.settingsLegalLabel}>Privacy Policy</Text>
          <Text style={styles.settingsLegalValue}>›</Text>
        </Pressable>
        <View style={styles.settingsDivider} />
        <Pressable
          onPress={() => Linking.openURL('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')}
          style={styles.settingsLegalRow}
        >
          <Text style={styles.settingsLegalLabel}>Terms of Use (EULA)</Text>
          <Text style={styles.settingsLegalValue}>›</Text>
        </Pressable>
      </View>

      {/* DEBUG PANEL (Subscription simulator strictly disabled in production builds) */}
      {props.showSettingsDebug && ((typeof __DEV__ !== 'undefined' && __DEV__) || (typeof process !== 'undefined' && process.env.NODE_ENV === 'test')) && (
        <View style={styles.card}>
          <Text style={[styles.settingsSectionTitle, { color: '#f59e0b' }]}>🔧 Developer Debug Mode</Text>
          <Text style={styles.settingsDescription}>Simulate different subscription tiers for testing paywall behaviour.</Text>
          <View style={styles.debugSubRow}>
            {(['free', 'monthly', 'annual'] as const).map((tier) => (
              <Pressable
                key={tier}
                onPress={() => props.onDebugSubTierChange(tier)}
                style={[styles.debugSubBtn, props.debugSubTier === tier && styles.debugSubBtnActive]}
              >
                <Text style={styles.debugSubBtnText}>{tier.charAt(0).toUpperCase() + tier.slice(1)}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={[styles.settingsDescription, { marginTop: 8 }]}>Active sensor logs:</Text>
          {props.outdoorState ? (
            <OutdoorDebugPanel state={props.outdoorState} logs={props.debugLogs} />
          ) : (
            <IndoorDebugPanel state={props.detectorState} logs={props.debugLogs} />
          )}
        </View>
      )}
    </ScrollView>
  );
}

function OnboardingWizard(props: {
  visible: boolean;
  onComplete: (
    preferredMode: LapMode,
    goal: OnboardingGoal,
    weight: string | null,
    weightUnit: 'lbs' | 'kg' | null
  ) => void;
}) {
  const [step, setStep] = useState(0);
  const [preferredMode, setPreferredMode] = useState<LapMode>('outdoor');
  const [selectedEnv, setSelectedEnv] = useState<'indoor' | 'outdoor' | 'both'>('outdoor');
  const [goal, setGoal] = useState<OnboardingGoal>('endurance');
  const [weight, setWeight] = useState('');
  const [wUnit, setWUnit] = useState<'lbs' | 'kg'>('lbs');

  const handleComplete = () => {
    const trimmed = weight.trim();
    props.onComplete(preferredMode, goal, trimmed || null, trimmed ? wUnit : null);
  };

  const handleSkipWeight = () => {
    props.onComplete(preferredMode, goal, null, null);
  };

  return (
    <Modal
      animationType="slide"
      transparent={true}
      visible={props.visible}
      onRequestClose={() => {}}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <Pressable style={styles.onboardingOverlay} onPress={Keyboard.dismiss}>
          <View style={styles.onboardingCard}>
            <ScrollView
              style={{ width: '100%' }}
              contentContainerStyle={{ alignItems: 'center' }}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              bounces={false}
            >
              {/* Step dots */}
              <View style={styles.onboardingDots}>
            {[0, 1, 2].map(i => (
              <View key={i} style={[styles.onboardingDot, step === i && styles.onboardingDotActive]} />
            ))}
          </View>

          {step === 0 && (
            <View style={styles.onboardingStep}>
              <Text style={styles.onboardingEmoji}>🏃‍♂️</Text>
              <Text style={styles.onboardingTitle}>Where do you walk or run?</Text>
              <Text style={styles.onboardingDesc}>
                Orbit automatically counts your laps using GPS outdoors or precision sensor fusion indoors.
              </Text>
              <View style={styles.onboardingChoiceList}>
                <Pressable
                  onPress={() => {
                    setSelectedEnv('outdoor');
                    setPreferredMode('outdoor');
                  }}
                  style={[
                    styles.onboardingChoiceCard,
                    selectedEnv === 'outdoor' && styles.onboardingChoiceCardActive,
                  ]}
                >
                  <Text style={styles.onboardingChoiceTitle}>☀️ Track, Park, or Trail</Text>
                  <Text style={styles.onboardingChoiceSub}>Hands-free background GPS lap tracking</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setSelectedEnv('indoor');
                    setPreferredMode('indoor');
                  }}
                  style={[
                    styles.onboardingChoiceCard,
                    selectedEnv === 'indoor' && styles.onboardingChoiceCardActive,
                  ]}
                >
                  <Text style={styles.onboardingChoiceTitle}>🏢 Home, Hallway, or Gym</Text>
                  <Text style={styles.onboardingChoiceSub}>Sensor fusion for indoor walking & running loops</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setSelectedEnv('both');
                    setPreferredMode('outdoor');
                  }}
                  style={[
                    styles.onboardingChoiceCard,
                    selectedEnv === 'both' && styles.onboardingChoiceCardActive,
                  ]}
                >
                  <Text style={styles.onboardingChoiceTitle}>🔄 Both Tracks & Indoors</Text>
                  <Text style={styles.onboardingChoiceSub}>Switch modes anytime based on weather</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => setStep(1)} style={styles.onboardingBtn}>
                <Text style={styles.onboardingBtnText}>Continue →</Text>
              </Pressable>
            </View>
          )}

          {step === 1 && (
            <View style={styles.onboardingStep}>
              <Text style={styles.onboardingEmoji}>🎯</Text>
              <Text style={styles.onboardingTitle}>What’s your main goal?</Text>
              <Text style={styles.onboardingDesc}>
                We’ll tailor Orbit’s lap tracking and coaching tools for you.
              </Text>
              <View style={styles.onboardingChoiceList}>
                <Pressable
                  onPress={() => setGoal('endurance')}
                  style={[
                    styles.onboardingChoiceCard,
                    goal === 'endurance' && styles.onboardingChoiceCardActive,
                  ]}
                >
                  <Text style={styles.onboardingChoiceTitle}>🏃 Track Longer Sessions (10+ Laps)</Text>
                  <Text style={styles.onboardingChoiceSub}>Stay focused without losing count</Text>
                </Pressable>
                <Pressable
                  onPress={() => setGoal('pace')}
                  style={[
                    styles.onboardingChoiceCard,
                    goal === 'pace' && styles.onboardingChoiceCardActive,
                  ]}
                >
                  <Text style={styles.onboardingChoiceTitle}>👻 Beat My Pace with Ghost Pacer</Text>
                  <Text style={styles.onboardingChoiceSub}>Race PR splits or faster negative splits</Text>
                </Pressable>
                <Pressable
                  onPress={() => setGoal('analytics')}
                  style={[
                    styles.onboardingChoiceCard,
                    goal === 'analytics' && styles.onboardingChoiceCardActive,
                  ]}
                >
                  <Text style={styles.onboardingChoiceTitle}>📈 Monitor Progress & Analytics</Text>
                  <Text style={styles.onboardingChoiceSub}>Track trends, personal bests, and export splits</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => setStep(2)} style={styles.onboardingBtn}>
                <Text style={styles.onboardingBtnText}>Continue →</Text>
              </Pressable>
              <Pressable onPress={() => setStep(0)} style={styles.onboardingSkipBtn}>
                <Text style={styles.onboardingSkipText}>← Back</Text>
              </Pressable>
            </View>
          )}

          {step === 2 && (
            <View style={styles.onboardingStep}>
              <Text style={styles.onboardingEmoji}>💪</Text>
              <Text style={styles.onboardingTitle}>Quick Calorie Profile</Text>
              <Text style={styles.onboardingDesc}>
                Optional — enter your weight so Orbit can estimate calories burned per workout.
              </Text>
              <View style={styles.weightRow}>
                <View style={styles.weightInputBox}>
                  <Text style={styles.inputLabel}>Weight</Text>
                  <TextInput
                    value={weight}
                    onChangeText={setWeight}
                    keyboardType="decimal-pad"
                    style={styles.weightTextInput}
                    placeholder="150"
                    placeholderTextColor="#6b7280"
                    maxLength={4}
                  />
                </View>
                <View style={styles.weightUnitBox}>
                  <Text style={styles.inputLabel}>Unit</Text>
                  <View style={styles.unitToggleRow}>
                    <Pressable
                      onPress={() => setWUnit('lbs')}
                      style={[styles.unitToggleBtn, wUnit === 'lbs' && styles.unitToggleBtnActive]}
                    >
                      <Text style={[styles.unitToggleText, wUnit === 'lbs' && styles.unitToggleTextActive]}>Lbs</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setWUnit('kg')}
                      style={[styles.unitToggleBtn, wUnit === 'kg' && styles.unitToggleBtnActive]}
                    >
                      <Text style={[styles.unitToggleText, wUnit === 'kg' && styles.unitToggleTextActive]}>Kg</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
              <Pressable onPress={handleComplete} style={styles.onboardingBtn}>
                <Text style={styles.onboardingBtnText}>✨ Start Tracking</Text>
              </Pressable>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 20 }}>
                <Pressable onPress={() => setStep(1)} style={styles.onboardingSkipBtn}>
                  <Text style={styles.onboardingSkipText}>← Back</Text>
                </Pressable>
                <Pressable onPress={handleSkipWeight} style={styles.onboardingSkipBtn}>
                  <Text style={styles.onboardingSkipText}>Skip for now</Text>
                </Pressable>
              </View>
            </View>
          )}
            </ScrollView>
          </View>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}


function DebugRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.debugRow}>
      <Text style={styles.debugLabel}>{label}</Text>
      <Text style={styles.debugValue}>{value}</Text>
    </View>
  );
}

const isIPad = Platform.OS === 'ios' && (Platform as any).isPad;

const styles = StyleSheet.create({
  setupSection: {
    marginBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1f2937',
    paddingBottom: 12,
  },
  setupSectionTitle: {
    color: '#38bdf8',
    fontSize: 14,
    fontWeight: 'bold',
    marginBottom: 10,
    textTransform: 'uppercase',
  },
  setupFieldLabel: {
    color: '#e5e7eb',
    fontSize: 14,
    fontWeight: '500',
    marginTop: 8,
    marginBottom: 6,
  },
  weightRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  weightInputBox: {
    flex: 1,
    marginRight: 12,
  },
  weightUnitBox: {
    flex: 1,
  },
  inputLabel: {
    color: '#9ca3af',
    fontSize: 12,
    marginBottom: 4,
    fontWeight: '500',
  },
  weightTextInput: {
    backgroundColor: '#1f2937',
    color: '#ffffff',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    borderWidth: 1,
    borderColor: '#374151',
  },
  unitToggleRow: {
    flexDirection: 'row',
    backgroundColor: '#1f2937',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#374151',
    padding: 2,
  },
  unitToggleBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 6,
  },
  unitToggleBtnActive: {
    backgroundColor: '#10b981',
  },
  unitToggleText: {
    color: '#9ca3af',
    fontSize: 14,
    fontWeight: '600',
  },
  unitToggleTextActive: {
    color: '#ffffff',
  },
  infoLinkBtn: {
    paddingVertical: 4,
  },
  infoLinkText: {
    color: '#38bdf8',
    fontSize: 13,
    textDecorationLine: 'underline',
  },
  modalScroll: {
    width: '100%',
    flexShrink: 1,
    marginVertical: 8,
  },
  infoSection: {
    marginBottom: 16,
  },
  infoSecTitle: {
    color: '#38bdf8',
    fontSize: 15,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  infoSecDesc: {
    color: '#d1d5db',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 6,
  },
  formulaText: {
    backgroundColor: '#1f2937',
    color: '#34d399',
    fontSize: 13,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    padding: 8,
    borderRadius: 6,
    marginVertical: 6,
    borderWidth: 1,
    borderColor: '#374151',
  },
  bulletText: {
    color: '#9ca3af',
    fontSize: 12,
    marginLeft: 8,
    marginTop: 2,
  },
  achievementBox: {
    backgroundColor: 'rgba(234, 179, 8, 0.15)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#eab308',
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  achievementEmoji: {
    fontSize: 32,
    marginRight: 12,
  },
  achievementTitle: {
    color: '#eab308',
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  achievementText: {
    color: '#ffffff',
    fontSize: 14,
  },
  safeArea: {
    flex: 1,
    backgroundColor: '#0b0f19',
  },
  flex: { flex: 1 },
  scroll: {
    padding: 20,
    gap: 18,
    paddingBottom: 124, // Generous padding to scroll comfortably past floating bottom tabs on all iPhones
  },
  title: {
    color: '#f8fafc',
    fontSize: 32,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 12,
    marginBottom: 4,
  },
  card: {
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 24,
    gap: 16,
    borderWidth: 1,
    borderColor: '#1f2937',
  },
  cardTitle: {
    color: '#cbd5e1',
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
  gpsBadgeRed: {
    backgroundColor: '#7f1d1d',
    borderColor: '#b91c1c',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginTop: 8,
  },
  gpsBadgeYellow: {
    backgroundColor: '#78350f',
    borderColor: '#d97706',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginTop: 8,
  },
  gpsBadgeGreen: {
    backgroundColor: '#064e3b',
    borderColor: '#059669',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginTop: 8,
  },
  gpsBadgeText: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
  },
  modeLabel: {
    color: '#94a3b8',
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 8,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 12,
  },
  modeOption: {
    flex: 1,
    backgroundColor: '#030712',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#374151',
  },
  modeOptionSelected: {
    borderColor: '#10b981',
    backgroundColor: '#064e3b',
  },
  modeOptionPressed: {
    opacity: 0.85,
  },
  modeRadio: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  modeRadioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#6b7280',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeRadioOuterSelected: {
    borderColor: '#10b981',
  },
  modeRadioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#10b981',
  },
  modeOptionLabel: {
    color: '#cbd5e1',
    fontSize: 16,
    fontWeight: '600',
  },
  modeOptionLabelSelected: {
    color: '#a7f3d0',
  },
  modeOptionHint: {
    color: '#6b7280',
    fontSize: 12,
    marginTop: 4,
    marginLeft: 30,
  },
  modeBadge: {
    color: '#a7f3d0',
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    textAlign: 'center',
  },
  input: {
    backgroundColor: '#030712',
    color: '#f8fafc',
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 20,
    fontSize: 32,
    fontWeight: '700',
    textAlign: 'center',
    borderWidth: 1,
    borderColor: '#374151',
  },
  primaryButton: {
    backgroundColor: '#10b981',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
  },
  primaryButtonPressed: { opacity: 0.85 },
  primaryButtonText: {
    color: '#022c22',
    fontSize: 18,
    fontWeight: '700',
  },
  secondaryButton: {
    flex: 1,
    backgroundColor: '#ef4444',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  secondaryButtonPressed: { opacity: 0.85 },
  secondaryButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  tertiaryButton: {
    flex: 1,
    backgroundColor: '#374151',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  tertiaryButtonPressed: { opacity: 0.85 },
  tertiaryButtonText: {
    color: '#e2e8f0',
    fontSize: 16,
    fontWeight: '600',
  },
  helpText: {
    color: '#94a3b8',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  counterBox: {
    alignItems: 'center',
    paddingVertical: 16,
  },
  counterValue: {
    color: '#f8fafc',
    fontSize: 96,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    lineHeight: 100,
  },
  counterDivider: {
    width: 80,
    height: 2,
    backgroundColor: '#4b5563',
    marginVertical: 8,
  },
  counterTarget: {
    color: '#94a3b8',
    fontSize: 24,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  progressBarTrack: {
    width: '100%',
    height: 10,
    backgroundColor: '#030712',
    borderRadius: 5,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#374151',
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: '#10b981',
  },
  progressLabel: {
    color: '#94a3b8',
    fontSize: 13,
    textAlign: 'right',
    marginTop: -8,
  },
  lapAdjustRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
    marginBottom: 4,
  },
  lapAdjustBtn: {
    flex: 1,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  lapAdjustBtnDisabled: {
    opacity: 0.4,
  },
  lapAdjustBtnText: {
    color: '#e2e8f0',
    fontSize: 13,
    fontWeight: '700',
  },
  liveActivityPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 6,
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.35)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
    marginBottom: 8,
  },
  liveActivityDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#10b981',
  },
  liveActivityPillText: {
    color: '#6ee7b7',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  liveActivitySettingBox: {
    marginBottom: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1f2937',
  },
  dynamicIslandPreview: {
    marginTop: 8,
    backgroundColor: '#020617',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    paddingVertical: 8,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dynamicIslandIcon: {
    fontSize: 13,
    color: '#10b981',
  },
  dynamicIslandTitle: {
    color: '#10b981',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  dynamicIslandLaps: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  appleHealthCard: {
    borderColor: 'rgba(244, 63, 94, 0.35)',
    backgroundColor: 'rgba(17, 24, 39, 0.96)',
  },
  appleHealthHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  appleHealthIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(244, 63, 94, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(244, 63, 94, 0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleHealthIconText: {
    fontSize: 22,
  },
  appleHealthConnectBtn: {
    marginTop: 12,
    backgroundColor: 'rgba(244, 63, 94, 0.16)',
    borderWidth: 1,
    borderColor: '#f43f5e',
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  appleHealthConnectBtnConnected: {
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderColor: '#10b981',
  },
  appleHealthConnectBtnText: {
    color: '#fda4af',
    fontWeight: '800',
    fontSize: 13,
  },
  appleHealthConnectBtnTextConnected: {
    color: '#6ee7b7',
  },
  appleHealthActionBtn: {
    width: '100%',
    marginTop: 10,
    backgroundColor: '#e11d48',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  appleHealthActionBtnSynced: {
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    borderWidth: 1,
    borderColor: '#10b981',
  },
  appleHealthActionBtnText: {
    color: '#ffffff',
    fontWeight: '800',
    fontSize: 14,
  },
  appleHealthSyncedBadge: {
    backgroundColor: 'rgba(244, 63, 94, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(244, 63, 94, 0.45)',
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  appleHealthSyncedBadgeText: {
    color: '#fda4af',
    fontSize: 10,
    fontWeight: '800',
  },
  statusText: {
    color: '#a7f3d0',
    fontSize: 16,
    textAlign: 'center',
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    gap: 12,
  },
  completeBanner: {
    color: '#fbbf24',
    fontSize: 28,
    fontWeight: '800',
    textAlign: 'center',
  },
  errorBox: {
    backgroundColor: '#7f1d1d',
    borderRadius: 12,
    padding: 12,
  },
  errorText: {
    color: '#fee2e2',
    fontSize: 13,
  },
  debugToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  debugToggleLabel: {
    color: '#4b5563',
    fontSize: 13,
  },
  debugPanel: {
    backgroundColor: '#030712',
    borderRadius: 12,
    padding: 16,
    gap: 6,
    borderWidth: 1,
    borderColor: '#1f2937',
  },
  debugHeader: {
    color: '#4b5563',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 4,
  },
  debugRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  debugLabel: {
    color: '#94a3b8',
    fontSize: 13,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  debugValue: {
    color: '#e2e8f0',
    fontSize: 13,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  statsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#030712',
    borderRadius: 12,
    padding: 12,
    marginTop: 8,
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
  },
  statLabel: {
    color: '#4b5563',
    fontSize: 12,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  statValue: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700',
  },
  summaryTable: {
    backgroundColor: '#030712',
    borderRadius: 12,
    padding: 16,
    gap: 12,
    width: '100%',
    marginVertical: 8,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryLabel: {
    color: '#94a3b8',
    fontSize: 14,
  },
  summaryValue: {
    color: '#fbbf24',
    fontSize: 16,
    fontWeight: '700',
  },
  animationContainer: {
    height: 48,
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: 12,
    backgroundColor: '#030712',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#374151',
    overflow: 'hidden',
  },
  walkingIcon: {
    fontSize: 28,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginVertical: 6,
    paddingHorizontal: 4,
  },
  toggleLabel: {
    color: '#cbd5e1',
    fontSize: 14,
    fontWeight: '600',
  },
  logsBox: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#1f2937',
    paddingTop: 8,
    gap: 4,
  },
  logText: {
    color: '#94a3b8',
    fontSize: 10,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  // Tab Navigation styles
  tabBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 70,
    backgroundColor: '#111827',
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#1f2937',
    paddingBottom: 8,
  },
  // Settings screen styles
  settingsSectionTitle: {
    color: '#38bdf8',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 8,
  },
  settingsDescription: {
    color: '#6b7280',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 8,
  },
  settingsSubRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 8,
  },
  settingsSubLabel: {
    color: '#94a3b8',
    fontSize: 14,
  },
  settingsSubValue: {
    color: '#fbbf24',
    fontSize: 14,
    fontWeight: '700',
  },
  settingsUpgradeBtn: {
    backgroundColor: 'rgba(139, 92, 246, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.3)',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 8,
  },
  settingsUpgradeBtnText: {
    color: '#c084fc',
    fontWeight: '700',
    fontSize: 14,
  },
  settingsVersionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#1f2937',
    marginBottom: 8,
  },
  settingsVersionLabel: {
    color: '#94a3b8',
    fontSize: 14,
  },
  settingsVersionValue: {
    color: '#e2e8f0',
    fontSize: 14,
    fontWeight: '600',
  },
  settingsLegalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
  },
  settingsLegalLabel: {
    color: '#94a3b8',
    fontSize: 14,
  },
  settingsLegalValue: {
    color: '#3b82f6',
    fontSize: 16,
    fontWeight: '600',
  },
  settingsDivider: {
    height: 1,
    backgroundColor: '#1f2937',
  },
  // Onboarding wizard styles
  onboardingOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  onboardingCard: {
    backgroundColor: '#111827',
    borderRadius: 24,
    padding: 24,
    width: '100%',
    maxWidth: 480, // Prevent stretching on tablets
    maxHeight: '88%', // Prevent overflow on small iPhones (SE / mini)
    borderWidth: 1,
    borderColor: '#1f2937',
    alignItems: 'center',
  },
  onboardingDots: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 28,
  },
  onboardingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#374151',
  },
  onboardingDotActive: {
    backgroundColor: '#10b981',
    width: 24,
  },
  onboardingStep: {
    width: '100%',
    alignItems: 'center',
  },
  onboardingEmoji: {
    fontSize: 56,
    marginBottom: 16,
  },
  onboardingTitle: {
    color: '#f8fafc',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 12,
  },
  onboardingDesc: {
    color: '#94a3b8',
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 24,
  },
  onboardingBtn: {
    backgroundColor: '#10b981',
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 40,
    alignItems: 'center',
    width: '100%',
    marginBottom: 10,
  },
  onboardingBtnText: {
    color: '#022c22',
    fontSize: 17,
    fontWeight: '800',
  },
  onboardingSkipBtn: {
    paddingVertical: 8,
  },
  onboardingSkipText: {
    color: '#4b5563',
    fontSize: 13,
    textDecorationLine: 'underline',
  },
  onboardingChoiceList: {
    width: '100%',
    gap: 10,
    marginBottom: 20,
  },
  onboardingChoiceCard: {
    backgroundColor: '#0f172a',
    borderWidth: 1.5,
    borderColor: '#1f2937',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  onboardingChoiceCardActive: {
    borderColor: '#10b981',
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
  },
  onboardingChoiceTitle: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
  onboardingChoiceSub: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 2,
  },
  freeTrialBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(139, 92, 246, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.45)',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 12,
  },
  freeTrialBannerTitle: {
    color: '#e9d5ff',
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
  },
  freeTrialBannerSub: {
    color: '#cbd5e1',
    fontSize: 11,
    lineHeight: 15,
  },
  freeTrialPill: {
    backgroundColor: '#8b5cf6',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  freeTrialPillText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '800',
  },
  postWorkoutUpsellCard: {
    width: '100%',
    backgroundColor: 'rgba(139, 92, 246, 0.16)',
    borderWidth: 1.5,
    borderColor: 'rgba(139, 92, 246, 0.5)',
    borderRadius: 16,
    padding: 16,
    marginTop: 12,
    alignItems: 'center',
  },
  postWorkoutUpsellTitle: {
    color: '#f5f3ff',
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 4,
  },
  postWorkoutUpsellSub: {
    color: '#cbd5e1',
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
    marginBottom: 12,
  },
  postWorkoutUpsellBtn: {
    backgroundColor: '#8b5cf6',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 20,
    width: '100%',
    alignItems: 'center',
  },
  postWorkoutUpsellBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  paywallModalContent: {
    backgroundColor: '#111827',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderBottomLeftRadius: isIPad ? 24 : 0,
    borderBottomRightRadius: isIPad ? 24 : 0,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: Platform.OS === 'ios' ? 32 : 18, // Clears iPhone Home Indicator on all models
    borderWidth: 1,
    borderColor: '#1f2937',
    borderBottomWidth: isIPad ? 1 : 0,
    maxHeight: '90%',
    width: isIPad ? 500 : '100%',
  },
  paywallScrollArea: {
    width: '100%',
    flexShrink: 1,
  },
  paywallScrollContent: {
    alignItems: 'center',
    paddingBottom: 8,
  },
  paywallStickyFooter: {
    width: '100%',
    borderTopWidth: 1,
    borderTopColor: '#1f2937',
    paddingTop: 12,
    alignItems: 'center',
  },
  planSelectorRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginBottom: 10,
  },
  planCard: {
    flex: 1,
    backgroundColor: '#0f172a',
    borderWidth: 1.5,
    borderColor: '#334155',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
    position: 'relative',
  },
  planCardSelected: {
    borderColor: '#10b981',
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
  },
  planBestBadge: {
    position: 'absolute',
    top: -9,
    backgroundColor: '#10b981',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
  },
  planBestBadgeText: {
    color: '#022c22',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  planCardTitle: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  planCardPrice: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '900',
    marginTop: 2,
  },
  planCardSub: {
    color: '#34d399',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  paywallPrimaryCta: {
    width: '100%',
    backgroundColor: '#8b5cf6',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginBottom: 6,
  },
  tabBarItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.5,
  },
  tabBarItemActive: {
    opacity: 1,
  },
  tabIcon: {
    fontSize: 20,
    color: '#f8fafc',
  },
  tabLabel: {
    fontSize: 12,
    color: '#cbd5e1',
    fontWeight: '600',
    marginTop: 2,
  },
  // Weather styles
  weatherBanner: {
    backgroundColor: 'rgba(31, 41, 55, 0.4)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.05)',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginBottom: 8,
    alignItems: 'center',
  },
  weatherText: {
    color: '#94a3b8',
    fontSize: 13,
    fontWeight: '600',
  },
  clampedDisclaimer: {
    color: '#f59e0b',
    fontSize: 12,
    textAlign: 'center',
    marginVertical: 4,
  },
  completedPaywallBtn: {
    backgroundColor: 'rgba(139, 92, 246, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.3)',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginVertical: 8,
  },
  completedPaywallText: {
    color: '#c084fc',
    fontWeight: '700',
    fontSize: 14,
  },
  exportBtn: {
    flex: 1,
    backgroundColor: '#3b82f6',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  exportBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 15,
  },
  // History tab styles
  emptyCard: {
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#1f2937',
  },
  emptyText: {
    color: '#94a3b8',
    textAlign: 'center',
    fontSize: 14,
    lineHeight: 20,
  },
  workoutItemCard: {
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#1f2937',
    marginBottom: 12,
  },
  workoutItemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  workoutItemDate: {
    color: '#cbd5e1',
    fontWeight: '700',
    fontSize: 13,
    flexShrink: 1,
  },
  workoutItemMode: {
    color: '#94a3b8',
    fontSize: 12,
    fontWeight: '600',
  },
  workoutItemLaps: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '800',
  },
  workoutItemTime: {
    color: '#6b7280',
    fontSize: 13,
    marginTop: 4,
  },
  historyLockedBanner: {
    backgroundColor: 'rgba(17, 24, 39, 0.8)',
    borderWidth: 1,
    borderColor: '#1f2937',
    borderRadius: 16,
    padding: 16,
    alignItems: 'center',
    marginVertical: 12,
  },
  historyLockedText: {
    color: '#fbbf24',
    fontWeight: '700',
    fontSize: 13,
  },
  // Analytics locked styles
  analyticsWrapper: {
    gap: 16,
  },
  lockCard: {
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 40,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#1f2937',
  },
  lockIcon: {
    fontSize: 48,
    marginBottom: 16,
  },
  lockTitle: {
    color: '#f8fafc',
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
  },
  lockDescription: {
    color: '#94a3b8',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginTop: 8,
    marginBottom: 24,
  },
  lockUpgradeBtn: {
    backgroundColor: '#8b5cf6',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 32,
  },
  lockUpgradeBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 16,
  },
  chartMockContainer: {
    height: 168,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    backgroundColor: '#030712',
    borderRadius: 12,
    padding: 16,
    marginTop: 8,
  },
  chartBarCol: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  chartBar: {
    width: 34,
    backgroundColor: '#8b5cf6',
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 4,
  },
  chartBarLabel: {
    color: '#94a3b8',
    fontSize: 10,
    fontWeight: '600',
  },
  chartBarText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '700',
  },
  chartMockLegend: {
    color: '#6b7280',
    fontSize: 10,
    textAlign: 'center',
    marginTop: 8,
  },
  // Paywall Modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    justifyContent: isIPad ? 'center' : 'flex-end',
    alignItems: isIPad ? 'center' : 'stretch',
  },
  modalContent: {
    backgroundColor: '#111827',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderBottomLeftRadius: isIPad ? 24 : 0,
    borderBottomRightRadius: isIPad ? 24 : 0,
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: Platform.OS === 'ios' ? 34 : 24, // Clears iPhone Home Indicator on all models
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#1f2937',
    borderBottomWidth: isIPad ? 1 : 0,
    maxHeight: '88%',
    width: isIPad ? 500 : '100%',
  },
  modalEmoji: {
    fontSize: 48,
    marginBottom: 8,
  },
  proBadge: {
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
    borderWidth: 1,
    borderColor: '#10b981',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    marginBottom: 10,
  },
  proBadgeText: {
    color: '#10b981',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  modalTitle: {
    color: '#f8fafc',
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'center',
  },
  modalSubtitle: {
    color: '#94a3b8',
    fontSize: 13,
    marginTop: 4,
    marginBottom: 16,
    textAlign: 'center',
    lineHeight: 18,
    paddingHorizontal: 8,
  },
  timelineCard: {
    alignSelf: 'stretch',
    backgroundColor: '#090d16',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 16,
    padding: 14,
    marginBottom: 16,
  },
  timelineHeader: {
    color: '#f1f5f9',
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 10,
  },
  timelineRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  timelineDotActive: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#10b981',
    marginTop: 4,
  },
  timelineDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#475569',
    marginTop: 4,
  },
  timelineConnector: {
    width: 2,
    height: 12,
    backgroundColor: '#334155',
    marginLeft: 4,
    marginVertical: 2,
  },
  timelineTextCol: {
    flex: 1,
  },
  timelineStepTitle: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '700',
  },
  timelineStepDesc: {
    color: '#94a3b8',
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  benefitsList: {
    alignSelf: 'stretch',
    backgroundColor: '#030712',
    borderRadius: 16,
    padding: 16,
    gap: 14,
    marginBottom: 18,
  },
  benefitRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  benefitIcon: {
    fontSize: 18,
    marginTop: 1,
  },
  benefitTextCol: {
    flex: 1,
  },
  benefitTitle: {
    color: '#f8fafc',
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 2,
  },
  benefitItem: {
    color: '#cbd5e1',
    fontSize: 12,
    lineHeight: 17,
  },
  modalBuyBtn: {
    backgroundColor: '#10b981',
    alignSelf: 'stretch',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
  },
  modalBuyBtnAnnual: {
    backgroundColor: '#10b981',
    alignSelf: 'stretch',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    shadowColor: '#10b981',
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
    marginBottom: 10,
  },
  bestValueBadge: {
    backgroundColor: '#047857',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    marginBottom: 4,
  },
  bestValueText: {
    color: '#ecfdf5',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  modalBuyBtnText: {
    color: '#ffffff',
    fontWeight: '800',
    fontSize: 16,
  },
  modalBuyBtnSubtext: {
    color: '#d1fae5',
    fontSize: 11,
    fontWeight: '500',
    marginTop: 3,
    textAlign: 'center',
  },
  modalBuyBtnMonthly: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    alignSelf: 'stretch',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginBottom: 10,
  },
  modalBuyBtnMonthlyText: {
    color: '#e2e8f0',
    fontWeight: '700',
    fontSize: 14,
  },
  modalBuyBtnMonthlySubtext: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '500',
    marginTop: 2,
  },
  cancelGuaranteeText: {
    color: '#94a3b8',
    fontSize: 11,
    textAlign: 'center',
    marginTop: 2,
    marginBottom: 4,
  },
  modalRowButtons: {
    flexDirection: 'row',
    gap: 16,
    marginTop: 8,
    alignSelf: 'stretch',
  },
  modalRestoreBtn: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalRestoreBtnText: {
    color: '#6b7280',
    fontSize: 14,
    fontWeight: '600',
  },
  modalCloseBtn: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalCloseBtnText: {
    color: '#ef4444',
    fontSize: 14,
    fontWeight: '600',
  },
  modalFooterLinks: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 8,
    gap: 8,
    marginBottom: 4,
  },
  modalFooterLinkText: {
    color: '#3b82f6',
    fontSize: 12,
    fontWeight: '500',
    textDecorationLine: 'underline',
  },
  modalFooterLinkDivider: {
    color: '#4b5563',
    fontSize: 12,
  },
  modalScrollView: {
    width: '100%',
  },
  modalScrollViewContent: {
    alignItems: 'center',
    paddingBottom: 8,
  },
  // Workout Details Modal styles
  modalActionExportRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 16,
    alignSelf: 'stretch',
  },
  exportItemBtn: {
    flex: 1,
    backgroundColor: '#3b82f6',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  exportItemBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 15,
  },
  customCheckbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#4b5563',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#030712',
  },
  customCheckboxSelected: {
    borderColor: '#8b5cf6',
    backgroundColor: '#8b5cf6',
  },
  customCheckboxCheck: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
    marginTop: -2,
  },
  debugSubControls: {
    backgroundColor: '#030712',
    borderWidth: 1,
    borderColor: '#1f2937',
    borderRadius: 12,
    padding: 12,
    marginTop: 8,
  },
  debugSubTitle: {
    color: '#94a3b8',
    fontSize: 12,
    fontWeight: 'bold',
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  debugSubRow: {
    flexDirection: 'row',
    gap: 8,
  },
  debugSubBtn: {
    flex: 1,
    backgroundColor: '#111827',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#374151',
    paddingVertical: 8,
    alignItems: 'center',
  },
  debugSubBtnActive: {
    backgroundColor: '#8b5cf6',
    borderColor: '#8b5cf6',
  },
  debugSubBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
  announcementBanner: {
    backgroundColor: 'rgba(59, 130, 246, 0.15)',
    borderWidth: 1,
    borderColor: '#3b82f6',
    borderRadius: 12,
    padding: 12,
    marginVertical: 4,
  },
  announcementText: {
    color: '#93c5fd',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  tierAnnouncementBanner: {
    backgroundColor: 'rgba(236, 72, 153, 0.15)',
    borderWidth: 1,
    borderColor: '#ec4899',
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
    width: '100%',
  },
  tierAnnouncementText: {
    color: '#fbcfe8',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  stravaSyncedBadge: {
    backgroundColor: 'rgba(252, 76, 2, 0.15)',
    borderColor: '#fc4c02',
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  stravaSyncedBadgeText: {
    color: '#fc4c02',
    fontSize: 11,
    fontWeight: '800',
  },
  ghostPickerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  ghostOptionBtn: {
    flexGrow: 1,
    flexBasis: '46%',
    backgroundColor: '#030712',
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ghostOptionActive: {
    backgroundColor: 'rgba(139, 92, 246, 0.2)',
    borderColor: '#8b5cf6',
  },
  ghostOptionLocked: {
    opacity: 0.85,
  },
  ghostOptionText: {
    color: '#94a3b8',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  ghostOptionTextActive: {
    color: '#a78bfa',
    fontWeight: '700',
  },
  ghostHintText: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 8,
    fontStyle: 'italic',
  },
  ghostTargetInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
    backgroundColor: '#030712',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1f2937',
  },
  ghostTargetLabel: {
    color: '#cbd5e1',
    fontSize: 13,
    fontWeight: '600',
  },
  ghostInput: {
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 8,
    paddingVertical: 4,
    paddingHorizontal: 12,
    color: '#38bdf8',
    fontWeight: '700',
    fontSize: 14,
    textAlign: 'center',
    width: 70,
  },
  proPillBadge: {
    backgroundColor: 'rgba(236, 72, 153, 0.2)',
    borderWidth: 1,
    borderColor: '#ec4899',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  proPillText: {
    color: '#f472b6',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
});
