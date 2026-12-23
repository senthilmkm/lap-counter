import { computeWorkoutAnalytics } from '../analytics';
import { DBWorkout, DBWorkoutLap } from '../../services/database';

describe('computeWorkoutAnalytics', () => {
  it('returns zeroed/null metrics (never fake mock numbers) when no workouts exist', () => {
    const summary = computeWorkoutAnalytics([], () => []);

    expect(summary.totalWorkouts).toBe(0);
    expect(summary.totalLaps).toBe(0);
    expect(summary.avgLapSeconds).toBeNull();
    expect(summary.avgCadenceSpm).toBeNull();
    expect(summary.avgDriftMeters).toBeNull();
    expect(summary.recentSessions).toEqual([]);
    expect(summary.bestMostLaps).toBe(0);
    expect(summary.bestFastestLapSeconds).toBeNull();
  });

  it('computes real averages, recent session bars, and PRs from indoor & outdoor workouts', () => {
    const workouts: DBWorkout[] = [
      {
        id: 'w2',
        startTime: new Date('2026-12-22T10:00:00Z').getTime(),
        endTime: new Date('2026-12-22T10:10:00Z').getTime(), // 600s
        mode: 'outdoor',
        totalLaps: 4,
        steps: 0,
        cadence: 0,
        strideLength: 0,
        yawDrift: 0,
      },
      {
        id: 'w1',
        startTime: new Date('2026-12-20T10:00:00Z').getTime(),
        endTime: new Date('2026-12-20T10:05:00Z').getTime(), // 300s
        mode: 'indoor',
        totalLaps: 6,
        steps: 600,
        cadence: 120,
        strideLength: 0.75,
        yawDrift: 1.4,
      },
    ];

    const lapsByWorkout: Record<string, DBWorkoutLap[]> = {
      w2: [
        { workoutId: 'w2', lapNumber: 1, durationSeconds: 155, steps: 0, distanceMeters: 400, timestamp: 1 },
        { workoutId: 'w2', lapNumber: 2, durationSeconds: 145, steps: 0, distanceMeters: 400, timestamp: 2 },
        { workoutId: 'w2', lapNumber: 3, durationSeconds: 150, steps: 0, distanceMeters: 400, timestamp: 3 },
        { workoutId: 'w2', lapNumber: 4, durationSeconds: 150, steps: 0, distanceMeters: 400, timestamp: 4 },
      ],
      w1: [
        { workoutId: 'w1', lapNumber: 1, durationSeconds: 52, steps: 100, distanceMeters: 0, timestamp: 1 },
        { workoutId: 'w1', lapNumber: 2, durationSeconds: 45, steps: 100, distanceMeters: 0, timestamp: 2 },
      ],
    };

    const summary = computeWorkoutAnalytics(workouts, (id) => lapsByWorkout[id] ?? []);

    expect(summary.totalWorkouts).toBe(2);
    expect(summary.totalLaps).toBe(10);
    expect(summary.indoorCount).toBe(1);
    expect(summary.outdoorCount).toBe(1);
    expect(summary.avgCadenceSpm).toBe(120); // excludes outdoor 0 cadence
    expect(summary.avgDriftMeters).toBe(1.4);
    expect(summary.bestMostLaps).toBe(6);
    expect(summary.bestFastestLapSeconds).toBe(45);
    expect(summary.bestLongestSessionSeconds).toBe(600);
    // Chronological order (oldest -> newest)
    expect(summary.recentSessions.map((s) => s.id)).toEqual(['w1', 'w2']);
    expect(summary.recentSessions.map((s) => s.laps)).toEqual([6, 4]);
  });
});
