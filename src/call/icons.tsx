/**
 * The call icons, drawn with plain views.
 *
 * The app ships no icon font and no SVG runtime, and a call button should not
 * depend on whichever emoji font the device happens to have. These are built
 * from rounded rectangles, border-radius and CSS-triangle borders so they take
 * a `color` prop (and therefore work in both themes) and stay crisp at any
 * size.
 *
 * Every icon renders inside a square of `size`, so callers can lay them out
 * without measuring.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';

type IconProps = { size?: number; color: string };

/**
 * The handset: a diagonal bar with a wide pad at each end — the classic
 * dumbbell silhouette. A plain capsule reads as a pencil at 21 dp, which is
 * exactly what a call button must not look like.
 */
export function PhoneIcon({ size = 22, color }: IconProps) {
  const pad = Math.round(size * 0.4);
  const padRadius = Math.round(size * 0.14);
  const bar = Math.round(size * 0.52);
  const thickness = Math.max(3, Math.round(size * 0.2));
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: bar,
          height: thickness,
          backgroundColor: color,
          transform: [{ rotate: '-45deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: pad,
          height: pad,
          borderRadius: padRadius,
          backgroundColor: color,
          left: size * 0.04,
          bottom: size * 0.04,
          transform: [{ rotate: '-45deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: pad,
          height: pad,
          borderRadius: padRadius,
          backgroundColor: color,
          right: size * 0.04,
          top: size * 0.04,
          transform: [{ rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

/** A camera body with its lens barrel. */
export function VideoIcon({ size = 22, color }: IconProps) {
  const bodyW = Math.round(size * 0.62);
  const bodyH = Math.round(size * 0.46);
  const tri = Math.round(size * 0.3);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View
          style={{
            width: bodyW,
            height: bodyH,
            borderRadius: Math.max(3, size * 0.12),
            borderWidth: Math.max(1.5, size * 0.09),
            borderColor: color,
          }}
        />
        <View
          style={{
            width: 0,
            height: 0,
            marginLeft: 1,
            borderTopWidth: tri / 2,
            borderBottomWidth: tri / 2,
            borderLeftWidth: tri * 0.8,
            borderTopColor: 'transparent',
            borderBottomColor: 'transparent',
            borderLeftColor: color,
          }}
        />
      </View>
    </View>
  );
}

/** A microphone: capsule, cradle, stem, foot. */
export function MicIcon({ size = 22, color, off = false }: IconProps & { off?: boolean }) {
  const capW = Math.round(size * 0.26);
  const capH = Math.round(size * 0.44);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: capW,
          height: capH,
          borderRadius: capW / 2,
          backgroundColor: color,
          marginTop: size * 0.04,
        }}
      />
      <View
        style={{
          width: capW * 1.9,
          height: capH * 0.62,
          borderWidth: Math.max(1.5, size * 0.08),
          borderTopWidth: 0,
          borderColor: color,
          borderBottomLeftRadius: capW,
          borderBottomRightRadius: capW,
          marginTop: -capH * 0.3,
        }}
      />
      <View style={{ width: Math.max(1.5, size * 0.08), height: size * 0.16, backgroundColor: color }} />
      <View
        style={{
          width: capW * 1.5,
          height: Math.max(1.5, size * 0.08),
          borderRadius: 2,
          backgroundColor: color,
        }}
      />
      {off ? (
        <View
          style={{
            position: 'absolute',
            width: size * 0.82,
            height: Math.max(1.8, size * 0.09),
            borderRadius: 2,
            backgroundColor: color,
            transform: [{ rotate: '45deg' }],
          }}
        />
      ) : null}
    </View>
  );
}

/** Speaker: cone + two sound arcs. */
export function SpeakerIcon({ size = 22, color, off = false }: IconProps & { off?: boolean }) {
  const bodyW = Math.round(size * 0.28);
  const bodyH = Math.round(size * 0.34);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View
          style={{
            width: bodyW,
            height: bodyH,
            borderRadius: 2,
            borderWidth: Math.max(1.4, size * 0.07),
            borderColor: color,
          }}
        />
        <View
          style={{
            width: 0,
            height: 0,
            borderTopWidth: size * 0.22,
            borderBottomWidth: size * 0.22,
            borderRightWidth: size * 0.3,
            borderTopColor: 'transparent',
            borderBottomColor: 'transparent',
            borderRightColor: color,
            marginRight: -size * 0.06,
          }}
        />
      </View>
      <View
        style={{
          position: 'absolute',
          right: size * 0.12,
          width: size * 0.34,
          height: size * 0.34,
          borderRadius: size * 0.17,
          borderWidth: Math.max(1.4, size * 0.06),
          borderLeftColor: 'transparent',
          borderColor: color,
          opacity: 0.9,
        }}
      />
      {off ? (
        <View
          style={{
            position: 'absolute',
            width: size * 0.86,
            height: Math.max(1.8, size * 0.09),
            borderRadius: 2,
            backgroundColor: color,
            transform: [{ rotate: '-45deg' }],
          }}
        />
      ) : null}
    </View>
  );
}

/** Flip camera: a camera body with a circular arrow over its corner. */
export function FlipCameraIcon({ size = 22, color }: IconProps) {
  const ring = Math.round(size * 0.42);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <VideoIcon size={size * 0.8} color={color} />
      <View
        style={{
          position: 'absolute',
          right: -size * 0.06,
          bottom: -size * 0.04,
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: Math.max(1.6, size * 0.075),
          borderColor: color,
          borderTopColor: 'transparent',
          transform: [{ rotate: '35deg' }],
        }}
      />
    </View>
  );
}

/** End call: the handset, hung up (rotated) in the danger colour. */
export function EndCallIcon({ size = 22, color }: IconProps) {
  return (
    <View style={{ width: size, height: size, transform: [{ rotate: '135deg' }] }}>
      <PhoneIcon size={size} color={color} />
    </View>
  );
}

/** A tiny glyph used by the chat call-log bubble. */
export function CallLogIcon({
  mode,
  size = 18,
  color,
}: IconProps & { mode: 'voice' | 'video' }) {
  return mode === 'video' ? (
    <VideoIcon size={size} color={color} />
  ) : (
    <PhoneIcon size={size} color={color} />
  );
}
