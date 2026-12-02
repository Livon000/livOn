import React, { useEffect, useRef, useState } from 'react';
import { Text, type TextStyle, type StyleProp } from 'react-native';
import { useThemeColors } from '../theme';

/**
 * Reveals `text` one character at a time, like a terminal typing it out.
 *
 * Behaviour:
 *  - `animate` false  -> renders the full text instantly (no work).
 *  - `animate` true   -> types out from empty at `charDelay` ms per character.
 *  - Long messages speed up so they never take longer than `maxDurationMs`.
 *  - The component stops updating once complete, so it costs nothing after that.
 */
export function TypewriterText({
  text,
  animate = false,
  charDelay = 28,
  maxDurationMs = 2600,
  style,
  onDone,
}: {
  text: string;
  animate?: boolean;
  charDelay?: number;
  maxDurationMs?: number;
  style?: StyleProp<TextStyle>;
  onDone?: () => void;
}) {
  const colors = useThemeColors();
  const [count, setCount] = useState(() => (animate ? 0 : text.length));
  const doneRef = useRef(false);

  useEffect(() => {
    if (!animate) {
      setCount(text.length);
      return;
    }
    // Never let a long message take too long: derive a per-char delay.
    const delay = Math.max(8, Math.min(charDelay, Math.floor(maxDurationMs / Math.max(1, text.length))));
    setCount(0);
    doneRef.current = false;

    let i = 0;
    const timer = setInterval(() => {
      i += 1;
      setCount(i);
      if (i >= text.length) {
        clearInterval(timer);
        if (!doneRef.current) {
          doneRef.current = true;
          onDone?.();
        }
      }
    }, delay);

    return () => clearInterval(timer);
    // Re-run only when the text itself changes or animation is toggled.
  }, [text, animate, charDelay, maxDurationMs]);

  const shown = count >= text.length ? text : text.slice(0, count);
  const typing = animate && count < text.length;

  return (
    <Text style={style}>
      {shown}
      {typing ? <Text style={[styles.caret, { color: colors.primaryText }]}>▍</Text> : null}
    </Text>
  );
}

const styles = {
  caret: {} as TextStyle,
};
