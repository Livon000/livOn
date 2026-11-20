import React from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { avatarColor, initials, colors as defaultColors, glow, useThemeColors } from './theme';
import type { User } from './api';

/** Legacy default shadow; components use `glow(colors.glow, …)` instead. */
export const shadow = glow(defaultColors.glow, 10, 0.35);

export function Avatar({
  user,
  size = 48,
  glowRing = true,
}: {
  user?: (Pick<User, 'name' | 'phone' | 'photoUrl'> & { id?: string }) | null;
  size?: number;
  glowRing?: boolean;
}) {
  const seed = user?.id || user?.phone || user?.name || '?';
  const color = avatarColor(seed);

  if (user?.photoUrl) {
    return (
      <View
        style={[
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            borderWidth: 1.5,
            borderColor: color,
            padding: 1.5,
          },
          glowRing ? glow(color, 10, 0.45) : null,
        ]}>
        <Image
          source={{ uri: user.photoUrl }}
          style={{ width: '100%', height: '100%', borderRadius: size / 2 }}
        />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderColor: color,
          backgroundColor: `${color}22`,
        },
        glowRing ? glow(color, 10, 0.4) : null,
      ]}>
      <Text style={{ color, fontSize: size * 0.38, fontWeight: '700', letterSpacing: 0.5 }}>
        {initials(user?.name, user?.phone)}
      </Text>
    </View>
  );
}

/** Neon "livOn" mark with glowing border and gradient-ish text. */
export function Logo({ size = 96 }: { size?: number }) {
  const colors = useThemeColors();
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size * 0.28,
          backgroundColor: colors.panel,
          borderWidth: 1.5,
          borderColor: colors.accent,
          alignItems: 'center',
          justifyContent: 'center',
        },
        glow(colors.accent, 20, 0.7),
      ]}>
      <Text style={{ color: colors.accent, fontSize: size * 0.3, fontWeight: '800', letterSpacing: 1 }}>
        livOn
      </Text>
    </View>
  );
}

/** Small neon status dot (online / connecting). */
export function StatusDot({ on, size = 8 }: { on: boolean; size?: number }) {
  const colors = useThemeColors();
  const color = on ? colors.accent : colors.subtext;
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
        },
        on ? glow(color, 8, 0.9) : null,
      ]}
    />
  );
}

/** Section label with a glowing tick, used on auth screens. */
export function GlowDivider() {
  const colors = useThemeColors();
  return (
    <View
      style={{
        height: 1,
        backgroundColor: colors.borderGlow,
        marginVertical: 18,
        ...(Platform.OS === 'ios' ? glow(colors.glow, 6, 0.5) : {}),
      }}
    />
  );
}

/** Kept for older call sites; prefer a themed container. */
export const common = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: defaultColors.bg },
});

const styles = StyleSheet.create({
  avatar: { alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 },
});
