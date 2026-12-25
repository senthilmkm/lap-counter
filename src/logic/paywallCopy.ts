export type PaywallTrigger =
  | 'onboarding'
  | 'lap_limit'
  | 'workout_limit'
  | 'ghost_pacer'
  | 'analytics'
  | 'history'
  | 'exports'
  | 'post_workout'
  | 'strava'
  | 'apple_health'
  | 'banner'
  | 'settings';

export type OnboardingGoal = 'endurance' | 'pace' | 'analytics';

export interface PaywallCopy {
  badge: string;
  title: string;
  subtitle: string;
  dismissLabel: string;
}

/**
 * Returns tailored, context-aware paywall messaging based on what triggered the paywall
 * and the user's selected onboarding goal.
 */
export function getPaywallCopy(
  trigger: PaywallTrigger,
  options?: {
    maxFreeLaps?: number;
    maxFreeWorkouts?: number;
    goal?: OnboardingGoal | null;
    completedLaps?: number;
  }
): PaywallCopy {
  const maxFreeLaps = options?.maxFreeLaps ?? 5;
  const maxFreeWorkouts = options?.maxFreeWorkouts ?? 5;
  const goal = options?.goal ?? null;
  const completedLaps = options?.completedLaps ?? 0;

  switch (trigger) {
    case 'onboarding':
      if (goal === 'endurance') {
        return {
          badge: '👑 ORBIT PRO • 7 DAYS FREE',
          title: 'Unlock Unlimited Laps for Every Session',
          subtitle: `Lift the ${maxFreeLaps}-lap free cap and track 10, 25, or 50+ laps hands-free with zero commitment today.`,
          dismissLabel: `Continue Free (${maxFreeWorkouts} workouts, ${maxFreeLaps}-lap limit)`,
        };
      }
      if (goal === 'pace') {
        return {
          badge: '👑 ORBIT PRO • 7 DAYS FREE',
          title: 'Beat Your Best Lap with Ghost Pacer',
          subtitle: 'Race your Personal Best or Negative Splits with live pace feedback and audio cues.',
          dismissLabel: `Continue Free (${maxFreeWorkouts} workouts, ${maxFreeLaps}-lap limit)`,
        };
      }
      if (goal === 'analytics') {
        return {
          badge: '👑 ORBIT PRO • 7 DAYS FREE',
          title: 'Track Every Split, Trend & Personal Best',
          subtitle: 'Unlock real workout analytics, full session history, and GPX/CSV exports free for 7 days.',
          dismissLabel: `Continue Free (${maxFreeWorkouts} workouts, ${maxFreeLaps}-lap limit)`,
        };
      }
      return {
        badge: '👑 ORBIT PRO • 7 DAYS FREE',
        title: 'Train Smarter. Beat Your Best Lap.',
        subtitle: `Unlock unlimited laps, Ghost Pacer coaching, and real workout analytics — $0.00 due today.`,
        dismissLabel: `Continue Free (${maxFreeWorkouts} workouts, ${maxFreeLaps}-lap limit)`,
      };

    case 'lap_limit':
      return {
        badge: '🏃 UNLIMITED LAPS',
        title: `Go Beyond ${maxFreeLaps} Laps per Session`,
        subtitle: `Free sessions are capped at ${maxFreeLaps} laps. Start your 7-day free trial to track 10, 25, or 50+ laps.`,
        dismissLabel: 'Not Now',
      };

    case 'workout_limit':
      return {
        badge: '🏆 FREE QUOTA COMPLETE',
        title: `You’ve Completed ${maxFreeWorkouts} Free Workouts!`,
        subtitle: 'Start your 7-day free trial ($0.00 due today) to continue tracking unlimited workouts, laps, and Apple Health rings.',
        dismissLabel: 'Not Now',
      };

    case 'ghost_pacer':
      return {
        badge: '👻 GHOST PACER PRO',
        title: 'Unlock PR Ghost & Negative Splits',
        subtitle: 'Race against your fastest historic lap or build stamina by pacing 2% faster each lap.',
        dismissLabel: 'Not Now',
      };

    case 'analytics':
      return {
        badge: '📈 REAL ANALYTICS',
        title: 'Unlock Your Performance Trends',
        subtitle: 'See your real average lap times, cadence consistency, session charts, and all-time Personal Bests.',
        dismissLabel: 'Not Now',
      };

    case 'history':
      return {
        badge: '🗂️ FULL HISTORY',
        title: 'Unlock Every Past Workout',
        subtitle: 'Free accounts display your last 3 workouts. Go Pro to view your entire history and per-lap splits.',
        dismissLabel: 'Not Now',
      };

    case 'exports':
      return {
        badge: '📁 GPX & CSV EXPORTS',
        title: 'Export Full GPS Trails & Lap Splits',
        subtitle: 'Download GPX and per-lap CSV files for Apple Health, Garmin Connect, Strava, or spreadsheets.',
        dismissLabel: 'Not Now',
      };

    case 'post_workout':
      return {
        badge: '🎉 GREAT WORKOUT',
        title:
          completedLaps >= maxFreeLaps
            ? `You Crushed ${completedLaps} Laps! Ready for More?`
            : 'Take Your Next Workout Further',
        subtitle: `Lift the ${maxFreeLaps}-lap cap, unlock real analytics, and export your splits — free for 7 days.`,
        dismissLabel: 'Maybe Later',
      };

    case 'strava':
      return {
        badge: '🟠 STRAVA SYNC',
        title: 'Auto-Sync Workouts to Strava',
        subtitle: 'Upload completed sessions and GPS routes to Strava with 1 tap or automated background sync.',
        dismissLabel: 'Not Now',
      };

    case 'apple_health':
      return {
        badge: '❤️ APPLE HEALTH SYNC',
        title: 'Close Your Apple Fitness Rings Automatically',
        subtitle: 'Sync completed lap workouts, distance, and active calories directly to Apple Health with Orbit Pro.',
        dismissLabel: 'Not Now',
      };

    case 'banner':
    case 'settings':
    default:
      return {
        badge: '👑 ORBIT PRO',
        title: 'Train Smarter. Beat Your Best Lap.',
        subtitle: 'Unlimited laps, Ghost Pacer coaching, real analytics, and GPX/CSV exports — 7 days free.',
        dismissLabel: 'Not Now',
      };
  }
}
