import { getPaywallCopy } from '../paywallCopy';

describe('getPaywallCopy', () => {
  it('tailors onboarding headline to the user selected goal', () => {
    const endurance = getPaywallCopy('onboarding', { maxFreeLaps: 5, maxFreeWorkouts: 5, goal: 'endurance' });
    expect(endurance.title).toContain('Unlimited Laps');
    expect(endurance.dismissLabel).toContain('5 workouts');
    expect(endurance.dismissLabel).toContain('5-lap limit');

    const pace = getPaywallCopy('onboarding', { maxFreeLaps: 5, goal: 'pace' });
    expect(pace.title).toContain('Ghost Pacer');

    const analytics = getPaywallCopy('onboarding', { maxFreeLaps: 5, goal: 'analytics' });
    expect(analytics.title).toContain('Split, Trend');
  });

  it('uses configured maxFreeWorkouts in workout_limit copy', () => {
    const workoutLimit = getPaywallCopy('workout_limit', { maxFreeWorkouts: 5 });
    expect(workoutLimit.title).toContain('5 Free Workouts');
    expect(workoutLimit.subtitle).toContain('unlimited workouts');
  });

  it('uses configured maxFreeLaps in lap_limit and post_workout copy', () => {
    const lapLimit = getPaywallCopy('lap_limit', { maxFreeLaps: 3 });
    expect(lapLimit.title).toContain('3 Laps');
    expect(lapLimit.subtitle).toContain('3 laps');

    const postWorkout = getPaywallCopy('post_workout', { maxFreeLaps: 5, completedLaps: 5 });
    expect(postWorkout.title).toContain('5 Laps');
  });

  it('returns distinct headlines for analytics, ghost_pacer, history, and exports triggers', () => {
    expect(getPaywallCopy('analytics').title).toContain('Performance Trends');
    expect(getPaywallCopy('ghost_pacer').title).toContain('PR Ghost');
    expect(getPaywallCopy('history').title).toContain('Past Workout');
    expect(getPaywallCopy('exports').title).toContain('GPS Trails');
    expect(getPaywallCopy('exports').badge).toContain('GPX & CSV');
  });
});
