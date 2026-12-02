/**
 * Floating pill tab bar.
 *
 * Icon only: a navy capsule floats above the gesture area and every destination
 * gets an equal slot, so six tabs fit with hit areas that get *wider* as the
 * screen does instead of shrinking to fit labels.
 *
 * The active destination is marked by ONE teal pill that slides between slots
 * (270 ms) rather than a per-tab highlight popping in and out. The pill is a
 * single absolutely-positioned Animated view, so the animation costs one
 * transform on the native driver instead of a re-render of every tab.
 *
 * Colours come from the theme roles only:
 *   page behind     background    (follows the scheme)
 *   capsule         navBar        (#1C2541 in both schemes)
 *   active pill     navPill       (#5BC0BE in both schemes)
 *   active glyph    onNavPill     (deep navy, 8.52:1 on the pill)
 *   inactive glyph  navIcon       (#A9B7C6, 7.39:1 on the capsule)
 *
 * `useTabBarSpace()` publishes the height the bar occupies. The bar grows with
 * the device's bottom inset (gesture bar vs three buttons), so a scrolling
 * screen that pads by a fixed number leaves its last row underneath the bar.
 */
import React from 'react';
import { Animated, Easing, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeColors, withAlpha, type ThemeColors } from '../theme';

type TabKind = 'chats' | 'coroms' | 'ai' | 'calls' | 'people' | 'settings';

const TAB_KIND: Record<string, TabKind> = {
  Chats: 'chats',
  Coroms: 'coroms',
  LivAi: 'ai',
  Calls: 'calls',
  People: 'people',
  Settings: 'settings',
};

/** Slot the glyph is drawn in. */
const GLYPH = 22;
/** Capsule height, and the bar's own padding above it and under it. */
const CAPSULE = 58;
const BAR_TOP = 10;
/** Breathing room between the capsule's shadow and the bar's own bottom edge. */
const BAR_FOOT = 14;
/** Inset of the tab track inside the capsule. */
const TRACK_PAD = 5;
/** Height of the sliding pill; 44 dp is a comfortable touch-sized cap. */
const PILL = 44;
/** How long the pill takes to travel between two tabs. */
const SLIDE_MS = 270;

/**
 * Height the bar takes at the bottom of a screen, including the device inset.
 * Screens that scroll pad their content by this plus their own gap.
 */
export function useTabBarSpace(): number {
  const insets = useSafeAreaInsets();
  return BAR_TOP + CAPSULE + Math.max(insets.bottom, 12) + BAR_FOOT;
}

/** Teeth evenly spaced on a ring around the gear hub, as top/left offsets. */
const GEAR_TEETH = Array.from({ length: 8 }, (_, i) => {
  const angle = (i * Math.PI) / 4;
  const radius = 8.5;
  const size = 2.6;
  return {
    left: GLYPH / 2 + radius * Math.sin(angle) - size / 2,
    top: GLYPH / 2 - radius * Math.cos(angle) - size / 2,
  };
});

/**
 * The bar's colours, read straight from the theme roles.
 *
 * The capsule is navy in BOTH schemes (spec: #1C2541), so the bar keeps its
 * identity when the rest of the app flips to light. Only the page strip behind
 * it follows the theme, and the capsule floats on it with a hairline rim.
 */
function tabTones(colors: ThemeColors) {
  return {
    bar: colors.background,
    capsule: colors.navBar,
    rim: withAlpha(colors.navIcon, 0.16),
    pill: colors.navPill,
    ink: colors.onNavPill,
    muted: colors.navIcon,
  };
}

type TabTones = ReturnType<typeof tabTones>;

/**
 * Line glyphs drawn from Views so they tint with the theme and need no icon
 * font. Every stroke is a full outline — a shape with transparent sides reads
 * as a half-drawn icon.
 */
function Glyph({ kind, color }: { kind: TabKind; color: string }) {
  let body: React.ReactNode;

  switch (kind) {
    case 'chats':
      body = (
        <View style={[styles.bubble, { borderColor: color }]}>
          <View style={styles.dots}>
            {[0, 1, 2].map(i => (
              <View key={i} style={[styles.dot, { backgroundColor: color }]} />
            ))}
          </View>
        </View>
      );
      break;

    case 'coroms':
      // A Corom is a private group only reachable through an invite QR, so the
      // glyph is the framed ▣ the chat list uses in its COROMS pill.
      body = (
        <View style={[styles.coromFrame, { borderColor: color }]}>
          <View style={[styles.coromCore, { backgroundColor: color }]} />
        </View>
      );
      break;

    case 'ai':
      // Liv AI: the same four-point sparkle the app uses for the assistant.
      body = (
        <Text allowFontScaling={false} style={[styles.sparkle, { color }]}>
          ✦
        </Text>
      );
      break;

    case 'calls':
      // A phone: upright outlined body with a speaker bar at the foot.
      body = (
        <View style={[styles.phone, { borderColor: color }]}>
          <View style={[styles.phoneBar, { backgroundColor: color }]} />
        </View>
      );
      break;

    case 'people':
      body = (
        <>
          <View style={styles.heads}>
            <View style={[styles.head, { borderColor: color, marginRight: 2 }]} />
            <View style={[styles.head, { borderColor: color }]} />
          </View>
          <View style={[styles.shoulders, { borderColor: color }]} />
        </>
      );
      break;

    default:
      // Settings: a gear — ring, hub and eight teeth around it.
      body = (
        <>
          <View style={[styles.gearRing, { borderColor: color }]} />
          <View style={[styles.gearHub, { backgroundColor: color }]} />
          {GEAR_TEETH.map(({ left, top }) => (
            <View
              key={`${left}-${top}`}
              style={[styles.tooth, { left, top, backgroundColor: color }]}
            />
          ))}
        </>
      );
  }

  return <View style={styles.glyphSlot}>{body}</View>;
}

function TabButton({
  label,
  kind,
  focused,
  onPress,
  tones,
}: {
  label: string;
  kind: TabKind;
  focused: boolean;
  onPress: () => void;
  tones: TabTones;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={label}
      onPress={onPress}
      activeOpacity={0.85}
      style={styles.slot}>
      <Glyph kind={kind} color={focused ? tones.ink : tones.muted} />
    </TouchableOpacity>
  );
}

export default function FloatingTabBar({ state, navigation }: BottomTabBarProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const tones = tabTones(colors);
  const count = state.routes.length;

  // Width of the tab track, measured once the capsule lays out. Until then the
  // pill stays invisible: a pill at x=0 would flash under the first tab.
  const [trackWidth, setTrackWidth] = React.useState(0);
  const slotWidth = trackWidth > 0 ? (trackWidth - TRACK_PAD * 2) / count : 0;
  const pillWidth = slotWidth > 0 ? Math.round(slotWidth * 0.84) : 0;
  const pillLeft = slotWidth > 0 ? TRACK_PAD + (slotWidth - pillWidth) / 2 : 0;

  // Position measured in tabs, so one value drives the whole travel.
  const position = React.useRef(new Animated.Value(state.index)).current;
  const lastIndex = React.useRef(state.index);

  React.useEffect(() => {
    if (state.index === lastIndex.current) return;
    lastIndex.current = state.index;
    Animated.timing(position, {
      toValue: state.index,
      duration: SLIDE_MS,
      easing: Easing.bezier(0.22, 0.61, 0.24, 1),
      useNativeDriver: true,
    }).start();
  }, [position, state.index]);

  const translateX =
    slotWidth > 0
      ? position.interpolate({
          inputRange: [0, Math.max(1, count - 1)],
          outputRange: [pillLeft, pillLeft + (count - 1) * slotWidth],
        })
      : 0;

  return (
    <View
      style={[
        styles.bar,
        {
          paddingTop: BAR_TOP,
          // Enough room under the capsule that its shadow lands on the page
          // instead of being cut off by the bezel.
          paddingBottom: Math.max(insets.bottom, 12) + BAR_FOOT,
          backgroundColor: tones.bar,
        },
      ]}>
      <View
        style={[
          styles.capsule,
          { backgroundColor: tones.capsule, borderColor: tones.rim },
        ]}
        onLayout={e => {
          const w = e.nativeEvent.layout.width;
          if (Math.abs(w - trackWidth) > 0.5) setTrackWidth(w);
        }}>
        {/* One pill, drawn behind the glyphs and slid between slots. */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.pill,
            {
              width: pillWidth,
              backgroundColor: tones.pill,
              opacity: pillWidth > 0 ? 1 : 0,
              transform: [{ translateX }],
            },
          ]}
        />

        {state.routes.map((route, index) => {
          const focused = state.index === index;

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigation.navigate(route.name);
            }
          };

          return (
            <TabButton
              key={route.key}
              label={route.name}
              kind={TAB_KIND[route.name] ?? 'chats'}
              focused={focused}
              onPress={onPress}
              tones={tones}
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    paddingHorizontal: 16,
  },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
    height: CAPSULE,
    borderRadius: CAPSULE / 2,
    paddingHorizontal: TRACK_PAD,
    borderWidth: StyleSheet.hairlineWidth,
    // The capsule is a surface, not a lamp: a soft dark shadow lifts it off the
    // page without competing with the teal pill.
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 18,
    shadowOpacity: 0.35,
    elevation: 0,
  },
  // Positioned by translateX; `left: 0` is the track's inside edge.
  pill: {
    position: 'absolute',
    left: 0,
    top: (CAPSULE - PILL) / 2,
    height: PILL,
    borderRadius: PILL / 2,
  },
  // Equal share of the capsule: every glyph sits at the same rhythm, and a six
  // tab bar gives each one ~a 44 dp+ target instead of the old 54 px slot.
  slot: {
    flex: 1,
    height: CAPSULE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyphSlot: {
    // glyph centred horizontally; vertical centring via parent slot
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // chats
  bubble: {
    width: 20,
    height: 16,
    borderRadius: 6,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dots: {
    flexDirection: 'row',
    marginTop: 1,
  },
  dot: {
    width: 2.6,
    height: 2.6,
    borderRadius: 1.3,
    marginHorizontal: 1.1,
  },

  // liv ai
  sparkle: {
    fontSize: 19,
    lineHeight: 22,
    fontWeight: '700',
  },

  // coroms
  coromFrame: {
    width: 19,
    height: 19,
    borderRadius: 5.5,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coromCore: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },

  // calls
  phone: {
    width: 12.5,
    height: 19,
    borderRadius: 3.5,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 2.2,
  },
  phoneBar: {
    width: 4.5,
    height: 1.6,
    borderRadius: 0.8,
  },

  // people
  heads: {
    flexDirection: 'row',
    marginTop: -1,
  },
  head: {
    width: 6.5,
    height: 6.5,
    borderRadius: 3.25,
    borderWidth: 1.6,
  },
  shoulders: {
    width: 19,
    height: 7,
    marginTop: 2,
    borderWidth: 1.8,
    borderBottomWidth: 0,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 8,
  },

  // settings
  gearRing: {
    width: 13,
    height: 13,
    borderRadius: 6.5,
    borderWidth: 1.8,
  },
  gearHub: {
    // centre the gear hub in the slot
    position: 'relative',
    width: 4.4,
    height: 4.4,
    borderRadius: 2.2,
  },
  tooth: {
    position: 'absolute',
    width: 2.6,
    height: 2.6,
    borderRadius: 1.2,
  },
});
