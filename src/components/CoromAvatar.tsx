import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, glow } from '../theme';

/** Initials fallback so a corom has a recognisable face without a photo. */
export function initialsFor(name: string): string {
  const words = (name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '#';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Circular badge for a group chat. Deliberately distinct from a person's
 * Avatar: a dashed neon ring + initials read as "a place", not a profile.
 */
export function CoromAvatar({ name, size = 48 }: { name: string; size?: number }) {
  return (
    <View
      style={[
        styles.ring,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: Math.max(1.2, size / 30),
        },
        glow(colors.accent, 9, 0.4),
      ]}>
      <View
        style={[
          styles.inner,
          { width: size - 6, height: size - 6, borderRadius: (size - 6) / 2 },
        ]}>
        <Text style={[styles.text, { fontSize: size * 0.34 }]}>{initialsFor(name)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: {
    alignItems: 'center',
    justifyContent: 'center',
    borderColor: 'rgba(0, 229, 255, 0.55)',
    backgroundColor: 'rgba(0, 229, 255, 0.06)',
  },
  inner: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(7, 12, 22, 0.85)',
  },
  text: { color: colors.accent, fontWeight: '800', letterSpacing: 1 },
});
