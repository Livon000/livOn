import React from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { AVATAR_RING, avatarColor, initials, colors as defaultColors, glow, isDark, mix, useThemeColors, withAlpha } from './theme';
import type { User } from './api';

/** Legacy default shadow; components use `glow(colors.glow, …)` instead. */
export const shadow = glow(defaultColors.glow, 10, 0.35);

export function Avatar({
  user,
  size = 48,
  glowRing = AVATAR_RING.enabled,
}: {
  user?: (Pick<User, 'name' | 'phone' | 'photoUrl'> & { id?: string }) | null;
  size?: number;
  glowRing?: boolean;
}) {
  const themeColors = useThemeColors();
  const seed = user?.id || user?.phone || user?.name || '?';
  const color = avatarColor(seed);
  // Plain round avatars by default (the reference look). The neon ring is kept
  // behind AVATAR_RING.enabled so it can return with one flip.
  const ring = glowRing;
  const halo = ring && isDark(themeColors.bg);

  if (user?.photoUrl) {
    return (
      <View
        style={[
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            borderWidth: ring ? 1.5 : 0,
            borderColor: color,
            padding: ring ? 1.5 : 0,
            overflow: 'hidden',
            backgroundColor: withAlpha(color, 0.18),
          },
          halo ? glow(color, 10, 0.45) : null,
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
          borderWidth: ring ? 1.5 : 0,
          borderColor: color,
          backgroundColor: withAlpha(color, 0.2),
        },
        halo ? glow(color, 10, 0.4) : null,
      ]}>
      <Text
        style={{
          color: isDark(themeColors.bg)
            ? mix(color, '#FFFFFF', 0.55)
            : mix(color, '#000000', 0.35),
          fontSize: size * 0.38,
          fontWeight: '700',
          letterSpacing: 0.5,
        }}>
        {initials(user?.name, user?.phone)}
      </Text>
    </View>
  );
}

/** Neon "livOn" mark with glowing border and gradient-ish text. */
/**
 * The app mark itself (the L∞ ribbon from the launcher icon), drawn without a
 * container box so the login screen leads with the logo, not a wordmark tile.
 * The asset is transparent around the ribbon, so it sits on any theme colour.
 */
export function Logo({ size = 96 }: { size?: number }) {
  const colors = useThemeColors();
  return (
    <View
      style={[
        { width: size, height: size, alignItems: 'center', justifyContent: 'center' },
        glow(colors.accent, 24, 0.55),
      ]}>
      <Image
        source={require('../assets/logo-mark.png')}
        style={{ width: size, height: size }}
        resizeMode="contain"
        accessible={false}
      />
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

/** A magnifier drawn from Views: one ring and one handle, tinted by `color`. */
export function SearchIcon({ color, size = 18 }: { color: string; size?: number }) {
  const ring = size * 0.72;
  const handle = size * 0.34;
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: Math.max(1.5, size * 0.09),
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: size * 0.02,
          bottom: size * 0.02,
          width: handle,
          height: Math.max(1.5, size * 0.09),
          borderRadius: 1,
          backgroundColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}


/**
 * Drawn stand-ins for the photo/video/voice messages. Replaces the colour
 * emoji (📷/🎬/🎤) so the chat list and media placeholders inherit the theme
 * instead of the system emoji font.
 */
export function MediaGlyph({
  kind,
  color,
  size = 28,
}: {
  kind: 'photo' | 'video' | 'voice';
  color: string;
  size?: number;
}) {
  if (kind === 'voice') {
    return (
      <View style={{ width: size, height: size * 0.8, flexDirection: 'row', alignItems: 'center' }}>
        {[0.45, 0.9, 0.6, 1, 0.5].map((h, i) => (
          <View
            key={i}
            style={{
              width: Math.max(2, size * 0.09),
              height: size * 0.8 * h,
              borderRadius: 2,
              backgroundColor: color,
              marginRight: size * 0.06,
            }}
          />
        ))}
      </View>
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size * 0.76,
        borderRadius: size * 0.16,
        borderWidth: Math.max(1.6, size * 0.07),
        borderColor: color,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}>
      {kind === 'video' ? (
        <View
          style={{
            width: 0,
            height: 0,
            borderTopWidth: size * 0.14,
            borderBottomWidth: size * 0.14,
            borderLeftWidth: size * 0.22,
            borderTopColor: 'transparent',
            borderBottomColor: 'transparent',
            borderLeftColor: color,
            marginLeft: size * 0.08,
          }}
        />
      ) : (
        <>
          <View
            style={{
              position: 'absolute',
              left: size * 0.2,
              top: size * 0.16,
              width: size * 0.14,
              height: size * 0.14,
              borderRadius: size * 0.07,
              backgroundColor: color,
            }}
          />
          <View
            style={{
              position: 'absolute',
              left: size * 0.16,
              bottom: -size * 0.12,
              width: size * 0.5,
              height: size * 0.4,
              borderRadius: size * 0.06,
              backgroundColor: color,
              opacity: 0.55,
              transform: [{ rotate: '-35deg' }],
            }}
          />
        </>
      )}
    </View>
  );
}
