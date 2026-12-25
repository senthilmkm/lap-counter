import '@testing-library/react-native';

// expo-keep-awake is a small surface; provide stable jest.fn() mocks so
// tests can assert the screen-on lifecycle.
jest.mock('expo-keep-awake', () => ({
  __esModule: true,
  activateKeepAwakeAsync: jest.fn(async () => undefined),
  deactivateKeepAwake: jest.fn(),
}));

// react-native-safe-area-context's native module never reports insets
// inside the test renderer, leaving Provider's children un-rendered.
// Stub it with passthrough components and zeroed insets.
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const frame = { x: 0, y: 0, width: 0, height: 0 };
  const passthrough = ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) =>
    React.createElement(View, props, children);
  return {
    SafeAreaProvider: passthrough,
    SafeAreaView: passthrough,
    SafeAreaConsumer: ({ children }: { children: (i: typeof insets) => React.ReactNode }) =>
      children(insets),
    SafeAreaInsetsContext: React.createContext(insets),
    SafeAreaFrameContext: React.createContext(frame),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
    initialWindowMetrics: { insets, frame },
  };
});

// Mock expo-speech (invokes onDone synchronously so voice-cue sessions release cleanly)
jest.mock('expo-speech', () => ({
  speak: jest.fn((_text: string, options?: { onDone?: () => void }) => {
    options?.onDone?.();
  }),
  isSpeakingAsync: jest.fn(async () => false),
  stop: jest.fn(),
}));

// Mock expo-audio session APIs used by voice cues
jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(async () => undefined),
  setIsAudioActiveAsync: jest.fn(async () => undefined),
}));

// Mock expo-store-review
jest.mock('expo-store-review', () => ({
  isAvailableAsync: jest.fn(async () => true),
  requestReview: jest.fn(async () => undefined),
  hasAction: jest.fn(async () => true),
  storeUrl: jest.fn(() => null),
}));

// Mock @kingstinct/react-native-healthkit
jest.mock('@kingstinct/react-native-healthkit', () => ({
  isHealthDataAvailable: jest.fn(() => true),
  isHealthDataAvailableAsync: jest.fn(async () => true),
  requestAuthorization: jest.fn(async () => true),
  saveWorkoutSample: jest.fn(async () => ({ uuid: 'mock-hk-workout-uuid' })),
  WorkoutActivityType: {
    running: 37,
    walking: 52,
  },
}));

// Mock expo-widgets (Live Activities)
const mockLiveActivityInstances: any[] = [];
jest.mock('expo-widgets', () => ({
  createLiveActivity: jest.fn(() => ({
    start: jest.fn((props: any) => {
      const inst = {
        getId: jest.fn(() => 'mock-live-activity-1'),
        update: jest.fn(async () => undefined),
        end: jest.fn(async () => {
          const idx = mockLiveActivityInstances.indexOf(inst);
          if (idx >= 0) mockLiveActivityInstances.splice(idx, 1);
        }),
        getPushToken: jest.fn(async () => null),
        addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
        __props: props,
      };
      mockLiveActivityInstances.push(inst);
      return inst;
    }),
    getInstances: jest.fn(() => [...mockLiveActivityInstances]),
  })),
  __resetMockLiveActivities: () => {
    mockLiveActivityInstances.length = 0;
  },
}));

// Mock @expo/ui/swift-ui and modifiers for Jest
jest.mock('@expo/ui/swift-ui', () => ({
  HStack: 'HStack',
  VStack: 'VStack',
  Text: 'Text',
  ProgressView: 'ProgressView',
  Spacer: 'Spacer',
}));

jest.mock('@expo/ui/swift-ui/modifiers', () => ({
  activityBackgroundTint: jest.fn((c: string) => ({ activityBackgroundTint: c })),
  font: jest.fn((opts: any) => ({ font: opts })),
  foregroundStyle: jest.fn((c: string) => ({ foregroundStyle: c })),
  padding: jest.fn((opts: any) => ({ padding: opts })),
  tint: jest.fn((c: string) => ({ tint: c })),
}));

// Mock expo-sqlite with in-memory key-value store for settings table
const mockSettingsStore: Record<string, string> = {};
jest.mock('expo-sqlite', () => ({
  openDatabaseSync: jest.fn(() => ({
    execSync: jest.fn(),
    runSync: jest.fn((sql: string, params: any[] = []) => {
      if (sql.includes('INSERT OR REPLACE INTO settings') && params.length >= 2) {
        mockSettingsStore[params[0]] = String(params[1]);
      } else if (sql.includes('DELETE FROM settings') || (sql.includes('WHERE key =') && params.length >= 1 && params[1] === '')) {
        delete mockSettingsStore[params[0]];
      }
      return { changes: 1, lastInsertRowId: 1 };
    }),
    getFirstSync: jest.fn((sql: string, params: any[] = []) => {
      if (sql.includes('SELECT value FROM settings WHERE key =') && params.length >= 1) {
        const val = mockSettingsStore[params[0]];
        return val !== undefined ? { value: val } : null;
      }
      return null;
    }),
    getAllSync: jest.fn(() => []),
  })),
}));

// Mock expo-file-system
jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    constructor(...parts: any[]) {
      this.uri = parts.map(part => typeof part === 'object' ? part.uri : part).join('/');
    }
    write = jest.fn();
    delete = jest.fn();
    exists = true;
    size = 100;
  }
  return {
    File: MockFile,
    Paths: {
      cache: { uri: 'file://mock-cache/' },
      document: { uri: 'file://mock-document/' },
    },
    EncodingType: { UTF8: 'utf8' },
    writeAsStringAsync: jest.fn(async () => undefined),
    cacheDirectory: 'file://mock-cache/',
  };
});

// Mock expo-sharing
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

// Mock react-native-purchases
jest.mock('react-native-purchases', () => ({
  __esModule: true,
  default: {
    configure: jest.fn(),
    setLogLevel: jest.fn(),
    enableAdServicesAttributionTokenCollection: jest.fn(async () => undefined),
    getCustomerInfo: jest.fn(async () => ({
      entitlements: { active: {} },
    })),
    getOfferings: jest.fn(async () => ({
      current: { availablePackages: [] },
    })),
    purchasePackage: jest.fn(async () => ({
      customerInfo: { entitlements: { active: {} } },
    })),
    restorePurchases: jest.fn(async () => ({
      entitlements: { active: {} },
    })),
  },
  LOG_LEVEL: { DEBUG: 0 },
}));

// Mock react-native-maps
jest.mock('react-native-maps', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  const MockMapView = (props: any) => React.createElement(View, props, props.children);
  const MockMarker = (props: any) => React.createElement(View, props, props.children);
  const MockPolyline = (props: any) => React.createElement(View, props, props.children);
  return {
    __esModule: true,
    default: MockMapView,
    Marker: MockMarker,
    Polyline: MockPolyline,
  };
});
