/**
 * A single card face. Deliberately drawn from Views and Text so it needs no
 * image assets and stays crisp at every density.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type ViewStyle } from 'react-native';

import { cardLabel, isRedCard, rankLabel, suitOf, SUIT_GLYPH } from '../donkey';
import { brand, useThemedStyles, type ResolvedTheme } from '../theme';

export type CardSize = 'hand' | 'pile' | 'mini';

const DIMENSIONS: Record<CardSize, { width: number; height: number; rank: number; suit: number }> = {
  hand: { width: 58, height: 84, rank: 16, suit: 14 },
  pile: { width: 44, height: 62, rank: 12, suit: 11 },
  mini: { width: 28, height: 40, rank: 9, suit: 8 },
};

type Props = {
  card?: string;
  /** Draw the patterned back instead of a face. */
  faceDown?: boolean;
  size?: CardSize;
  selected?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  style?: ViewStyle | ViewStyle[];
};

export default function PlayingCard({
  card,
  faceDown = false,
  size = 'hand',
  selected = false,
  disabled = false,
  onPress,
  style,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const dims = DIMENSIONS[size];
  const label = card ? cardLabel(card) : 'card';

  const body = faceDown ? (
    <View style={[styles.card, styles.back, dims, style]}>
      <View style={styles.backInset}>
        <Text style={[styles.backMark, { fontSize: dims.rank + 2 }]}>◆</Text>
      </View>
    </View>
  ) : (
    <View
      style={[
        styles.card,
        styles.face,
        dims,
        selected && styles.selected,
        disabled && styles.disabled,
        style,
      ]}>
      <Text
        allowFontScaling={false}
        style={[
          styles.rank,
          { fontSize: dims.rank },
          isRedCard(card ?? '') ? styles.red : styles.black,
        ]}>
        {card ? rankLabel(card) : '?'}
      </Text>
      <Text
        allowFontScaling={false}
        style={[
          styles.cornerSuit,
          { fontSize: dims.suit },
          isRedCard(card ?? '') ? styles.red : styles.black,
        ]}>
        {card ? SUIT_GLYPH[suitOf(card) ?? 'S'] : ''}
      </Text>
      <Text
        allowFontScaling={false}
        style={[
          styles.centerSuit,
          { fontSize: dims.width * 0.48 },
          isRedCard(card ?? '') ? styles.red : styles.black,
        ]}>
        {card ? SUIT_GLYPH[suitOf(card) ?? 'S'] : ''}
      </Text>
    </View>
  );

  if (!onPress) return body;

  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={faceDown ? 'face-down card' : label}
      accessibilityState={{ disabled, selected }}>
      {body}
    </TouchableOpacity>
  );
}

const makeStyles = (_theme: ResolvedTheme) =>
  StyleSheet.create({
    card: {
      width: 58,
      height: 84,
      borderRadius: 8,
      borderWidth: 1,
      overflow: 'hidden',
    },
    face: {
      backgroundColor: '#F8F7F1',
      borderColor: '#C9D3DF',
      paddingHorizontal: 5,
      paddingTop: 3,
    },
    back: {
      backgroundColor: '#0A1B2F',
      borderColor: brand.edgeSoft,
      padding: 4,
    },
    backInset: {
      flex: 1,
      borderRadius: 5,
      borderWidth: 1,
      borderColor: 'rgba(0, 243, 255, 0.32)',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(0, 243, 255, 0.06)',
    },
    backMark: { color: brand.cyan, opacity: 0.8 },
    rank: { fontWeight: '800', letterSpacing: -0.3 },
    cornerSuit: { fontWeight: '800', marginTop: -2 },
    centerSuit: {
      position: 'absolute',
      right: 5,
      bottom: 2,
      opacity: 0.9,
    },
    black: { color: '#141A24' },
    red: { color: '#C6354F' },
    selected: {
      borderColor: brand.mint,
      borderWidth: 2,
      shadowColor: brand.mint,
      shadowOpacity: 0.75,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 0 },
      elevation: 8,
      transform: [{ translateY: -10 }],
    },
    disabled: { opacity: 0.42 },
  });
