import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';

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
 * Avatar: a neon ring reads as "a place", not a profile — and the initials or
 * the group's own photo sit inside it.
 */
export function CoromAvatar({
  name,
  size = 48,
  uri,
}: {
  name: string;
  size?: number;
  /** The corom's group photo. Falls back to initials when absent or broken. */
  uri?: string | null;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [broken, setBroken] = useState(false);

  // A new photo deserves a fresh attempt even if the previous URL failed.
  useEffect(() => {
    setBroken(false);
  }, [uri]);

  const inner = size - 6;
  const showPhoto = !!uri && !broken;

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
          { width: inner, height: inner, borderRadius: inner / 2 },
        ]}>
        {showPhoto ? (
          <Image
            source={{ uri: uri! }}
            onError={() => setBroken(true)}
            resizeMode="cover"
            style={{ width: inner, height: inner, borderRadius: inner / 2 }}
          />
        ) : (
          <Text style={[styles.text, { fontSize: size * 0.34 }]}>{initialsFor(name)}</Text>
        )}
      </View>
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    ring: {
      alignItems: 'center',
      justifyContent: 'center',
      borderColor: 'rgba(0, 229, 255, 0.55)',
      backgroundColor: 'rgba(0, 229, 255, 0.06)',
    },
    inner: {
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      backgroundColor: 'rgba(7, 12, 22, 0.85)',
    },
    text: { color: colors.accent, fontWeight: '800', letterSpacing: 1 },
  });
