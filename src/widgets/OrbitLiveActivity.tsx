import React from 'react';
import { createLiveActivity } from 'expo-widgets';
import { HStack, ProgressView, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  activityBackgroundTint,
  font,
  foregroundStyle,
  padding,
  tint,
} from '@expo/ui/swift-ui/modifiers';

export interface OrbitLiveActivityProps {
  laps: number;
  targetLaps: number;
  mode: 'indoor' | 'outdoor';
  isPaused: boolean;
  isFinished: boolean;
  /** Unix timestamp (ms) when the workout timer started (adjusted for pauses). */
  timerStartMs: number;
  /** Optional Ghost Pacer badge text (e.g. "⚡ -3s Ahead" or "🐢 +2s Behind"). */
  ghostLabel?: string;
  /** Secondary stat (e.g. "1.24 mi • 118 kcal" or "420 steps • 38 kcal"). */
  metricLine: string;
}

/**
 * Native SwiftUI iOS Lock Screen & Dynamic Island Live Activity for Orbit.
 * Rendered directly by WidgetKit on iOS 16.2+ via `expo-widgets`.
 */
const OrbitLiveActivityLayout = (props: OrbitLiveActivityProps) => {
  'widget';

  const progress = Math.min(1, Math.max(0, props.laps / Math.max(1, props.targetLaps)));
  const modeLabel = props.mode === 'outdoor' ? 'Outdoor GPS' : 'Indoor';
  const startDate = new Date(props.timerStartMs || Date.now());
  const futureDate = new Date(startDate.getTime() + 12 * 60 * 60 * 1000);
  const accentColor = props.isFinished ? '#10b981' : props.isPaused ? '#f59e0b' : '#8b5cf6';

  return {
    // Lock Screen & Notification Center Banner
    banner: (
      <VStack
        spacing={8}
        modifiers={[padding({ all: 16 }), activityBackgroundTint('#0f172a')]}
      >
        <HStack spacing={6}>
          <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#10b981')]}>
            ⚡ ORBIT
          </Text>
          <Text modifiers={[font({ size: 12, weight: 'medium' }), foregroundStyle('#94a3b8')]}>
            • {modeLabel}
          </Text>
          <Spacer />
          {props.isFinished ? (
            <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#10b981')]}>
              🎉 COMPLETE
            </Text>
          ) : props.isPaused ? (
            <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#f59e0b')]}>
              ⏸ PAUSED
            </Text>
          ) : (
            <Text
              timerInterval={{ lower: startDate, upper: futureDate }}
              countsDown={false}
              modifiers={[
                font({ size: 13, weight: 'semibold', design: 'monospaced' }),
                foregroundStyle('#e2e8f0'),
              ]}
            />
          )}
        </HStack>

        <HStack spacing={8}>
          <HStack spacing={4}>
            <Text modifiers={[font({ size: 28, weight: 'heavy', design: 'rounded' }), foregroundStyle('#f8fafc')]}>
              Lap {props.laps}
            </Text>
            <Text modifiers={[font({ size: 18, weight: 'semibold', design: 'rounded' }), foregroundStyle('#64748b')]}>
              / {props.targetLaps}
            </Text>
          </HStack>
          <Spacer />
          <VStack spacing={2}>
            {props.ghostLabel ? (
              <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#c4b5fd')]}>
                {props.ghostLabel}
              </Text>
            ) : null}
            <Text modifiers={[font({ size: 12, weight: 'medium' }), foregroundStyle('#94a3b8')]}>
              {props.metricLine}
            </Text>
          </VStack>
        </HStack>

        <ProgressView
          value={progress}
          modifiers={[tint(accentColor)]}
        />
      </VStack>
    ),

    // Dynamic Island: Compact Left
    compactLeading: (
      <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle('#10b981')]}>
        ⚡
      </Text>
    ),

    // Dynamic Island: Compact Right
    compactTrailing: (
      <Text modifiers={[font({ size: 13, weight: 'bold', design: 'rounded' }), foregroundStyle('#f8fafc')]}>
        {props.laps}/{props.targetLaps}
      </Text>
    ),

    // Dynamic Island: Minimal (when sharing Dynamic Island with another app)
    minimal: (
      <Text modifiers={[font({ size: 11, weight: 'bold', design: 'rounded' }), foregroundStyle('#10b981')]}>
        {props.laps}/{props.targetLaps}
      </Text>
    ),

    // Dynamic Island: Expanded Top-Left
    expandedLeading: (
      <VStack spacing={2}>
        <Text modifiers={[font({ size: 11, weight: 'bold' }), foregroundStyle('#10b981')]}>
          ⚡ ORBIT
        </Text>
        <Text modifiers={[font({ size: 11, weight: 'medium' }), foregroundStyle('#94a3b8')]}>
          {modeLabel}
        </Text>
      </VStack>
    ),

    // Dynamic Island: Expanded Top-Right
    expandedTrailing: (
      <VStack spacing={2}>
        {props.isFinished ? (
          <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#10b981')]}>
            Done!
          </Text>
        ) : props.isPaused ? (
          <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#f59e0b')]}>
            Paused
          </Text>
        ) : (
          <Text
            timerInterval={{ lower: startDate, upper: futureDate }}
            countsDown={false}
            modifiers={[
              font({ size: 13, weight: 'bold', design: 'monospaced' }),
              foregroundStyle('#f8fafc'),
            ]}
          />
        )}
      </VStack>
    ),

    // Dynamic Island: Expanded Center
    expandedCenter: (
      <Text modifiers={[font({ size: 22, weight: 'heavy', design: 'rounded' }), foregroundStyle('#f8fafc')]}>
        Lap {props.laps} / {props.targetLaps}
      </Text>
    ),

    // Dynamic Island: Expanded Bottom
    expandedBottom: (
      <VStack spacing={6} modifiers={[padding({ horizontal: 8, bottom: 4 })]}>
        <HStack>
          <Text modifiers={[font({ size: 12, weight: 'medium' }), foregroundStyle('#94a3b8')]}>
            {props.metricLine}
          </Text>
          <Spacer />
          {props.ghostLabel ? (
            <Text modifiers={[font({ size: 12, weight: 'bold' }), foregroundStyle('#c4b5fd')]}>
              {props.ghostLabel}
            </Text>
          ) : null}
        </HStack>
        <ProgressView
          value={progress}
          modifiers={[tint(accentColor)]}
        />
      </VStack>
    ),
  };
};

export const OrbitWorkoutLiveActivity = createLiveActivity<OrbitLiveActivityProps>(
  'OrbitWorkoutLiveActivity',
  OrbitLiveActivityLayout
);
