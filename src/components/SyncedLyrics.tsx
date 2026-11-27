import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { activeLineIndex, parseLrc, type LrcLine } from '../karaoke';
import { useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';

type Props = {
  lrc: string;
  /** Position in the backing track, in milliseconds. */
  positionMs: number;
  /** Lines visible around the active one (odd numbers centre best). */
  rows?: number;
  /** Bubble-size type; the composer uses `large`. */
  variant?: 'bubble' | 'large';
};

/**
 * Karaoke lyric window.
 *
 * A fixed window (not a scrolling list) is what makes the highlight readable:
 * the active line always sits in the same place, so the eye never chases it.
 * Word-level timings fill the line left-to-right when the LRC carries them.
 */
export default function SyncedLyrics({ lrc, positionMs, rows = 3, variant = 'bubble' }: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const lines = useMemo(() => parseLrc(lrc), [lrc]);
  const index = activeLineIndex(lines, positionMs);

  if (lines.length === 0) {
    return (
      <Text style={[styles.empty, variant === 'large' && styles.emptyLarge]}>
        No synced lyrics for this track — sing it your way.
      </Text>
    );
  }

  const half = Math.floor(rows / 2);
  const start = Math.max(0, Math.min(lines.length - rows, index - half));
  const window = lines.slice(start, start + rows);

  return (
    <View style={styles.wrap}>
      {window.map((line, i) => {
        const lineIndex = start + i;
        const isActive = lineIndex === index;
        const isNext = lineIndex === index + 1;
        return (
          <Text
            key={`${lineIndex}-${line.at}`}
            numberOfLines={1}
            style={[
              styles.line,
              variant === 'large' && styles.lineLarge,
              isNext && styles.nextLine,
              isActive && styles.activeLine,
              variant === 'large' && isActive && styles.activeLineLarge,
            ]}>
            {isActive && line.words ? (
              <WordFill line={line} positionMs={positionMs} accent={colors.accent} text={colors.text} />
            ) : (
              line.text || '♪'
            )}
          </Text>
        );
      })}
    </View>
  );
}

/** Word-level fill: sung words go bright, the rest stays dim. */
function WordFill({
  line,
  positionMs,
  accent,
  text,
}: {
  line: LrcLine;
  positionMs: number;
  accent: string;
  text: string;
}) {
  return (
    <>
      {line.words!.map((word, i) => (
        <Text key={i} style={{ color: word.at <= positionMs ? accent : text, opacity: word.at <= positionMs ? 1 : 0.62 }}>
          {word.text}
        </Text>
      ))}
    </>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    wrap: { width: '100%' },
    line: {
      color: colors.subtext,
      fontSize: 12,
      lineHeight: 18,
      textAlign: 'center',
      opacity: 0.72,
    },
    lineLarge: { fontSize: 17, lineHeight: 26, opacity: 0.62 },
    nextLine: { opacity: 0.5 },
    activeLine: {
      color: colors.text,
      fontWeight: '800',
      opacity: 1,
      textShadowColor: colors.glowInk,
      textShadowRadius: 8,
    },
    activeLineLarge: { fontSize: 19, lineHeight: 28 },
    empty: {
      color: colors.subtext,
      fontSize: 11,
      lineHeight: 16,
      textAlign: 'center',
      opacity: 0.8,
    },
    emptyLarge: { fontSize: 14, lineHeight: 20 },
  });
