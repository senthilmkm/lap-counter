import { Platform } from 'react-native';
import {
  __resetLiveActivityForTests,
  endWorkoutLiveActivity,
  setLiveActivityEnabled,
  startWorkoutLiveActivity,
  updateWorkoutLiveActivity,
} from '../liveActivity';
import { OrbitWorkoutLiveActivity } from '../../widgets/OrbitLiveActivity';

const originalOS = Platform.OS;
const setOS = (os: string) =>
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });

beforeEach(() => {
  __resetLiveActivityForTests();
  const widgetsMock = require('expo-widgets');
  widgetsMock.__resetMockLiveActivities?.();
  setLiveActivityEnabled(true);
  jest.clearAllMocks();
});

afterAll(() => setOS(originalOS));

const sampleProps = {
  laps: 1,
  targetLaps: 10,
  mode: 'outdoor' as const,
  isPaused: false,
  isFinished: false,
  timerStartMs: 1_700_000_000_000,
  metricLine: '0.25 mi • 25 kcal',
};

describe('liveActivity service', () => {
  it('starts, updates, and ends a Live Activity on iOS', async () => {
    setOS('ios');

    const started = await startWorkoutLiveActivity(sampleProps);
    expect(started).toBe(true);
    expect(OrbitWorkoutLiveActivity.start).toHaveBeenCalledWith(
      sampleProps,
      'orbitapp://workout'
    );

    const instances = OrbitWorkoutLiveActivity.getInstances();
    expect(instances.length).toBe(1);

    const updated = await updateWorkoutLiveActivity({ ...sampleProps, laps: 2 });
    expect(updated).toBe(true);
    expect(instances[0].update).toHaveBeenCalledWith({ ...sampleProps, laps: 2 });

    await endWorkoutLiveActivity({ ...sampleProps, laps: 10, isFinished: true });
    expect(instances[0].end).toHaveBeenCalledWith('default', {
      ...sampleProps,
      laps: 10,
      isFinished: true,
    });
  });

  it('dismisses immediately when stopped/reset without isFinished', async () => {
    setOS('ios');
    await startWorkoutLiveActivity(sampleProps);
    const [inst] = OrbitWorkoutLiveActivity.getInstances();

    await endWorkoutLiveActivity();
    expect(inst.end).toHaveBeenCalledWith('immediate', undefined);
  });

  it('does not start on Android or when disabled in Settings', async () => {
    setOS('android');
    expect(await startWorkoutLiveActivity(sampleProps)).toBe(false);
    expect(OrbitWorkoutLiveActivity.start).not.toHaveBeenCalled();

    setOS('ios');
    setLiveActivityEnabled(false);
    expect(await startWorkoutLiveActivity(sampleProps)).toBe(false);
    expect(OrbitWorkoutLiveActivity.start).not.toHaveBeenCalled();
  });
});
