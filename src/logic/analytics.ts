import { DBWorkout, DBWorkoutLap } from '../services/database';

export interface RecentSessionBar {
  id: string;
  label: string;
  laps: number;
  avgLapSeconds: number;
  cadenceSpm: number | null;
  mode: 'indoor' | 'outdoor';
}

export interface WorkoutAnalyticsSummary {
  totalWorkouts: number;
  totalLaps: number;
  totalDurationSeconds: number;
  indoorCount: number;
  outdoorCount: number;
  avgLapSeconds: number | null;
  avgCadenceSpm: number | null;
  avgDriftMeters: number | null;
  recentSessions: RecentSessionBar[];
  bestMostLaps: number;
  bestFastestLapSeconds: number | null;
  bestLongestSessionSeconds: number;
}

/**
 * Computes real workout analytics from persisted SQLite workouts and lap splits.
 * Never returns fabricated placeholder metrics when no data exists.
 */
export function computeWorkoutAnalytics(
  workouts: DBWorkout[],
  getLapsForWorkout: (workoutId: string) => DBWorkoutLap[],
  storedPRs?: {
    mostLaps?: number;
    fastestLapSeconds?: number;
    longestSessionSeconds?: number;
  }
): WorkoutAnalyticsSummary {
  const storedMost = storedPRs?.mostLaps ?? 0;
  const storedLongest = storedPRs?.longestSessionSeconds ?? 0;
  const storedFastest =
    storedPRs?.fastestLapSeconds !== undefined &&
    storedPRs.fastestLapSeconds > 0 &&
    storedPRs.fastestLapSeconds < 999999
      ? storedPRs.fastestLapSeconds
      : null;

  if (workouts.length === 0) {
    return {
      totalWorkouts: 0,
      totalLaps: 0,
      totalDurationSeconds: 0,
      indoorCount: 0,
      outdoorCount: 0,
      avgLapSeconds: null,
      avgCadenceSpm: null,
      avgDriftMeters: null,
      recentSessions: [],
      bestMostLaps: storedMost,
      bestFastestLapSeconds: storedFastest,
      bestLongestSessionSeconds: storedLongest,
    };
  }

  let totalLaps = 0;
  let totalDurationSeconds = 0;
  let indoorCount = 0;
  let outdoorCount = 0;

  let cadenceSum = 0;
  let cadenceCount = 0;
  let driftSum = 0;
  let driftCount = 0;

  let lapDurationSum = 0;
  let lapDurationCount = 0;

  let bestMostLaps = storedMost;
  let bestLongestSessionSeconds = storedLongest;
  let bestFastestLapSeconds: number | null = storedFastest;

  for (const w of workouts) {
    const durationSec = Math.max(0, Math.round((w.endTime - w.startTime) / 1000));
    totalLaps += w.totalLaps;
    totalDurationSeconds += durationSec;

    if (w.mode === 'indoor') {
      indoorCount += 1;
      if (w.yawDrift > 0) {
        driftSum += w.yawDrift;
        driftCount += 1;
      }
    } else {
      outdoorCount += 1;
    }

    if (w.cadence > 0) {
      cadenceSum += w.cadence;
      cadenceCount += 1;
    }

    if (w.totalLaps > bestMostLaps) {
      bestMostLaps = w.totalLaps;
    }
    if (durationSec > bestLongestSessionSeconds) {
      bestLongestSessionSeconds = durationSec;
    }

    const laps = getLapsForWorkout(w.id);
    if (laps.length > 0) {
      for (const lap of laps) {
        if (lap.durationSeconds > 0) {
          lapDurationSum += lap.durationSeconds;
          lapDurationCount += 1;
          if (bestFastestLapSeconds === null || lap.durationSeconds < bestFastestLapSeconds) {
            bestFastestLapSeconds = Math.round(lap.durationSeconds);
          }
        }
      }
    } else if (w.totalLaps > 0 && durationSec > 0) {
      const avgSec = durationSec / w.totalLaps;
      lapDurationSum += durationSec;
      lapDurationCount += w.totalLaps;
      if (bestFastestLapSeconds === null || avgSec < bestFastestLapSeconds) {
        bestFastestLapSeconds = Math.round(avgSec);
      }
    }
  }

  // Show up to the 5 most recent sessions ordered chronologically (oldest -> newest)
  const recentFive = workouts.slice(0, 5).reverse();
  const recentSessions: RecentSessionBar[] = recentFive.map((w) => {
    const durationSec = Math.max(0, Math.round((w.endTime - w.startTime) / 1000));
    const avgLapSec = w.totalLaps > 0 ? Math.round(durationSec / w.totalLaps) : 0;
    const d = new Date(w.startTime);
    const label = `${d.getMonth() + 1}/${d.getDate()}`;
    return {
      id: w.id,
      label,
      laps: w.totalLaps,
      avgLapSeconds: avgLapSec,
      cadenceSpm: w.cadence > 0 ? Math.round(w.cadence) : null,
      mode: w.mode,
    };
  });

  return {
    totalWorkouts: workouts.length,
    totalLaps,
    totalDurationSeconds,
    indoorCount,
    outdoorCount,
    avgLapSeconds: lapDurationCount > 0 ? Math.round(lapDurationSum / lapDurationCount) : null,
    avgCadenceSpm: cadenceCount > 0 ? Math.round(cadenceSum / cadenceCount) : null,
    avgDriftMeters: driftCount > 0 ? Number((driftSum / driftCount).toFixed(1)) : null,
    recentSessions,
    bestMostLaps,
    bestFastestLapSeconds,
    bestLongestSessionSeconds,
  };
}
