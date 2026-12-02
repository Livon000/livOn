/**
 * The single call affordance in the chat header.
 *
 * It replaces the two emoji buttons that used to sit there (a camera and a
 * handset) with one drawn icon that adapts to the theme, a 44 dp tap target, a
 * press animation and a small sheet offering Voice call / Video call. The sheet
 * is a transparent modal so it is never clipped by the header's gradient.
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PhoneIcon, VideoIcon } from './icons';
import { useThemeColors, withAlpha } from '../theme';

type Props = {
  onVoice: () => void;
  onVideo: () => void;
  disabled?: boolean;
};

export default function CallMenuButton({ onVoice, onVideo, disabled }: Props) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const press = (to: number) =>
    Animated.spring(scale, {
      toValue: to,
      useNativeDriver: true,
      damping: 14,
      stiffness: 320,
      mass: 0.5,
    }).start();

  const iconColor = colors.onSurface;

  const options = useMemo(
    () => [
      {
        key: 'voice',
        label: 'Voice call',
        hint: 'Audio only',
        icon: (c: string) => <PhoneIcon size={20} color={c} />,
        run: onVoice,
      },
      {
        key: 'video',
        label: 'Video call',
        hint: 'Camera and audio',
        icon: (c: string) => <VideoIcon size={20} color={c} />,
        run: onVideo,
      },
    ],
    [onVoice, onVideo]
  );

  return (
    <>
      <Pressable
        onPress={() => !disabled && setOpen(true)}
        onPressIn={() => press(0.88)}
        onPressOut={() => press(1)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel="Start a call"
        accessibilityHint="Opens voice and video call options"
        hitSlop={4}
        style={({ pressed }) => [
          styles.button,
          {
            borderColor: withAlpha(colors.primary, pressed ? 0.55 : 0.28),
            backgroundColor: withAlpha(colors.primary, pressed ? 0.2 : 0.1),
            opacity: disabled ? 0.45 : 1,
          },
        ]}>
        <Animated.View style={{ transform: [{ scale }] }}>
          <PhoneIcon size={21} color={iconColor} />
        </Animated.View>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close call menu">
          <View
            style={[
              styles.sheet,
              {
                top: insets.top + 54,
                backgroundColor: colors.surfaceAlt,
                borderColor: colors.outline,
              },
            ]}>
            {options.map(option => (
              <Pressable
                key={option.key}
                onPress={() => {
                  setOpen(false);
                  option.run();
                }}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                style={({ pressed }) => [
                  styles.row,
                  pressed && { backgroundColor: withAlpha(colors.primary, 0.12) },
                ]}>
                <View
                  style={[
                    styles.rowIcon,
                    { backgroundColor: withAlpha(colors.primary, 0.14) },
                  ]}>
                  {option.icon(colors.onSurface)}
                </View>
                <View style={styles.rowCopy}>
                  <Text style={[styles.rowLabel, { color: colors.onSurface }]}>{option.label}</Text>
                  <Text style={[styles.rowHint, { color: colors.onSurfaceMuted }]}>{option.hint}</Text>
                </View>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(3, 7, 13, 0.35)' },
  sheet: {
    position: 'absolute',
    right: 10,
    minWidth: 208,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 6,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginHorizontal: 4,
    borderRadius: 12,
  },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowCopy: { flex: 1 },
  rowLabel: { fontSize: 14.5, fontWeight: '700' },
  rowHint: { fontSize: 11.5, marginTop: 1 },
});
