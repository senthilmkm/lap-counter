import { act, renderHook } from '@testing-library/react-native';
import {
  useLapCounter,
  FREE_LAP_UNDO_WINDOW_MS,
  FREE_MAX_LAP_UNDOS_PER_SESSION,
} from '../useLapCounter';

describe('useLapCounter.adjustLap (manual +1 / -1 with free-tier anti-abuse guard)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('increments lap count with +1 and finishes when reaching target', async () => {
    const { result } = renderHook(() => useLapCounter());

    await act(async () => {
      await result.current.start({ mode: 'indoor', targetLaps: 2, isPremium: false });
    });

    act(() => {
      const res = result.current.adjustLap(1, { isPremium: false });
      expect(res.ok).toBe(true);
    });
    expect(result.current.state.count).toBe(1);
    expect(result.current.state.phase).not.toBe('finished');

    act(() => {
      const res = result.current.adjustLap(1, { isPremium: false });
      expect(res.ok).toBe(true);
    });
    expect(result.current.state.count).toBe(2);
    expect(result.current.state.phase).toBe('finished');

    await act(async () => {
      await result.current.reset();
    });
  });

  it('allows free users up to 2 undos within the 30s window, then blocks further undos', async () => {
    const { result } = renderHook(() => useLapCounter());

    await act(async () => {
      await result.current.start({ mode: 'indoor', targetLaps: 5, isPremium: false });
    });

    // Add 3 laps and undo twice within 30s -> allowed
    act(() => {
      result.current.adjustLap(1, { isPremium: false });
    });
    act(() => {
      result.current.adjustLap(1, { isPremium: false });
    });
    act(() => {
      result.current.adjustLap(1, { isPremium: false });
    });
    expect(result.current.state.count).toBe(3);

    for (let i = 0; i < FREE_MAX_LAP_UNDOS_PER_SESSION; i++) {
      act(() => {
        const res = result.current.adjustLap(-1, { isPremium: false });
        expect(res.ok).toBe(true);
      });
    }
    expect(result.current.state.count).toBe(1);

    // 3rd undo on free tier must be blocked
    act(() => {
      const res = result.current.adjustLap(-1, { isPremium: false });
      expect(res).toEqual({ ok: false, reason: 'free_undo_limit' });
    });
    expect(result.current.state.count).toBe(1);

    await act(async () => {
      await result.current.reset();
    });
  });

  it('blocks free-tier undo after the 30-second window expires', async () => {
    const { result } = renderHook(() => useLapCounter());

    await act(async () => {
      await result.current.start({ mode: 'indoor', targetLaps: 5, isPremium: false });
    });

    act(() => {
      result.current.adjustLap(1, { isPremium: false });
    });
    expect(result.current.state.count).toBe(1);

    // Advance past 30s undo window
    act(() => {
      jest.advanceTimersByTime(FREE_LAP_UNDO_WINDOW_MS + 1000);
    });

    act(() => {
      const res = result.current.adjustLap(-1, { isPremium: false });
      expect(res).toEqual({ ok: false, reason: 'free_undo_window' });
    });
    expect(result.current.state.count).toBe(1);

    await act(async () => {
      await result.current.reset();
    });
  });

  it('allows Pro users unlimited undos even after 30 seconds', async () => {
    const { result } = renderHook(() => useLapCounter());

    await act(async () => {
      await result.current.start({ mode: 'outdoor', targetLaps: 10, isPremium: true });
    });

    act(() => {
      result.current.adjustLap(1, { isPremium: true });
    });
    act(() => {
      result.current.adjustLap(1, { isPremium: true });
    });
    act(() => {
      result.current.adjustLap(1, { isPremium: true });
    });

    // Advance well past 30s
    act(() => {
      jest.advanceTimersByTime(FREE_LAP_UNDO_WINDOW_MS + 60_000);
    });

    // All 3 undos succeed for Pro
    for (let i = 0; i < 3; i++) {
      act(() => {
        const res = result.current.adjustLap(-1, { isPremium: true });
        expect(res.ok).toBe(true);
      });
    }
    expect(result.current.state.count).toBe(0);

    await act(async () => {
      await result.current.reset();
    });
  });
});
