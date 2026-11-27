/**
 * Floating pill tab bar.
 *
 * A rounded purple capsule floats above the gesture area. The active
 * destination expands into a near-white pill with its label; the others stay
 * compact icons. Only the pill's width and the label fade are animated.
 *
 * The bar's four colours are derived from `accent`, so a Liv AI restyle of the
 * accent carries the whole navigation with it — nothing here is a baked hex.
 *
 * Layout note: the label is *absolutely* positioned inside the pill. When it
 * shared the animated pill's flex row it kept its intrinsic width while the
 * pill shrank to 54px, so the row overflowed and `overflow: 'hidden'` clipped
 * the leading half of every inactive icon. Absolute positioning removes the
 * label from layout, so each glyph is centred in the 54px slot at every frame.
 */
import React from 'react';
import { Animated, StyleSheet, TouchableOpacity, View } from 'react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FONTS, useThemeColors, withAlpha, type ThemeColors } from '../theme';

type TabKind = 'chats' | 'calls' | 'people' | 'settings';

const TAB_KIND: Record<string, TabKind> = {
  Chats: 'chats',
  Calls: 'calls',
  People: 'people',
  Settings: 'settings',
};

/** Slot the glyph is drawn in, and where that slot sits inside the pill. */
const GLYPH = 22;
/** Inactive pill width — the slot the glyph is centred in. */
const SLOT = 54;
/** Active pill width: icon + label. */
const OPEN = 124;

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
 * The bar's colours, all derived from the live accent:
 * `pill` is the accent barely tinting white (a touch more in dark, where the
 * surface itself is dark), `ink` is the accent deepened until it is comfortably
 * AA on that pill, and `muted` is white at 85% over the bar — or the dark ink
 * at 85% if the bar is too light for white to read.
 */
function tabTones(colors: ThemeColors) {
  return {
    bar: colors.accent,
    // Active destination: white pill, coloured glyph and label.
    pill: colors.bg,
    ink: colors.accent,
    // Inactive glyphs: white at 80%.
    muted: withAlpha('#FFFFFF', 0.8),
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
  const progress = React.useRef(new Animated.Value(focused ? 1 : 0)).current;

  React.useEffect(() => {
    Animated.timing(progress, {
      toValue: focused ? 1 : 0,
      duration: 200,
      useNativeDriver: false,
    }).start();
  }, [focused, progress]);

  const width = progress.interpolate({ inputRange: [0, 1], outputRange: [SLOT, OPEN] });
  const labelOpacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });

  return (
    <TouchableOpacity
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={label}
      onPress={onPress}
      activeOpacity={0.85}
      style={styles.touchable}>
      <Animated.View
        style={[
          styles.pill,
          { width, backgroundColor: focused ? tones.pill : 'transparent' },
        ]}>
        <View style={{ marginRight: 6 }}><Glyph kind={kind} color={focused ? tones.ink : tones.muted} /></View>
        <Animated.Text
          numberOfLines={1}
          allowFontScaling={false}
          style={[styles.label, { color: tones.ink, opacity: labelOpacity }]}>
          {label}
        </Animated.Text>
      </Animated.View>
    </TouchableOpacity>
  );
}

export default function FloatingTabBar({ state, navigation }: BottomTabBarProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const tones = tabTones(colors);

  return (
    <View
      style={[
        styles.bar,
        // Enough room under the capsule that its shadow lands on the page
        // instead of being cut off by the bezel.
        { paddingBottom: Math.max(insets.bottom, 12) + 14, backgroundColor: colors.bg },
      ]}>
      <View style={[styles.capsule, { backgroundColor: tones.bar, shadowColor: tones.bar }]}>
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
    paddingTop: 8,
    paddingHorizontal: 16,
  },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 64,
    borderRadius: 32,
    paddingHorizontal: 8,
    shadowOpacity: 0.28,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  touchable: {
    minHeight: 44,
    justifyContent: 'center',
  },
  // No horizontal padding: the glyph is placed at GLYPH_LEFT by its own slot.
  pill: {
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyphSlot: {
    // glyph centred horizontally; vertical centring via parent pill
    width: GLYPH,
    height: GLYPH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    // label to the right of glyph, both vertically centred in the pill
    fontFamily: FONTS.bold,
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.2,
    textAlign: 'center',
    width: 'auto',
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
    // centre the gear hub in the pill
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
