import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView as NativeWebView } from 'react-native-webview';

// react-native-webview 14.0.1 declares `WebView<P = undefined>`, which collapses
// its props to `never` under React 19's types. The runtime component is fine.
const WebView = NativeWebView as any;

export type YtState = 'unstarted' | 'playing' | 'paused' | 'buffering' | 'ended' | 'cued';

export type YoutubePlayerHandle = {
  play: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
};

type Props = {
  videoId: string;
  /** Start position in seconds when the player is first readied. */
  startSeconds?: number;
  height?: number;
  /** Start playback as soon as the IFrame player is ready (a tap usually happens first). */
  playOnReady?: boolean;
  onReady?: (durationMs: number) => void;
  onState?: (state: YtState, positionMs: number) => void;
  /** Fires ~4× a second while the video advances. */
  onProgress?: (positionMs: number, durationMs: number) => void;
  onError?: (code: number) => void;
};

/**
 * The official YouTube IFrame player inside a WebView.
 *
 * A thin HTML page owns the IFrame API and reports state/position back over
 * the WebView bridge; JS drives it through injected `__yt*` helpers. The
 * player is always visible — the terms require that — so callers give it a
 * real size instead of hiding it behind audio-only playback.
 */
const YoutubePlayer = forwardRef<YoutubePlayerHandle, Props>(function YoutubePlayer(
  {
    videoId,
    startSeconds = 0,
    height = 200,
    playOnReady = false,
    onReady,
    onState,
    onProgress,
    onError,
  },
  ref
) {
  const webRef = useRef<any>(null);
  const callbacks = useRef({ onReady, onState, onProgress, onError, playOnReady });
  callbacks.current = { onReady, onState, onProgress, onError, playOnReady };
  const ready = useRef(false);

  const html = useMemo(
    () => `<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<meta name="referrer" content="origin" />
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #000; overflow: hidden; }
  #player { width: 100%; height: 100%; }
  iframe { width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<div id="player"></div>
<script src="https://www.youtube.com/iframe_api"></script>
<script>
  var player = null;
  function post(msg) {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(msg));
  }
  function onYouTubeIframeAPIReady() {
    player = new YT.Player('player', {
      videoId: '${videoId.replace(/[^A-Za-z0-9_-]/g, '')}',
      playerVars: {
        autoplay: 0,
        controls: 0,
        disablekb: 1,
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        iv_load_policy: 3,
        fs: 0,
        origin: 'https://com.livon',
        widget_referrer: 'https://com.livon/app'
      },
      events: {
        onReady: function () {
          post({ type: 'ready', duration: player.getDuration() || 0 });
        },
        onStateChange: function (e) {
          post({ type: 'state', state: e.data, position: player.getCurrentTime() || 0 });
        },
        onError: function (e) {
          post({ type: 'error', code: e.data });
        }
      }
    });
    setInterval(function () {
      if (!player || typeof player.getCurrentTime !== 'function') return;
      var t = player.getCurrentTime() || 0;
      post({ type: 'time', position: t, duration: player.getDuration() || 0 });
    }, 250);
  }
  window.__ytPlay = function () { if (player) player.playVideo(); };
  window.__ytPause = function () { if (player) player.pauseVideo(); };
  window.__ytSeek = function (s) { if (player) player.seekTo(s, true); };
</script>
</body>
</html>`,
    [videoId]
  );

  const run = useCallback((code: string) => {
    webRef.current?.injectJavaScript(`${code}; true;`);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      play: () => run('window.__ytPlay && window.__ytPlay()'),
      pause: () => run('window.__ytPause && window.__ytPause()'),
      seek: (seconds: number) => run(`window.__ytSeek && window.__ytSeek(${Math.max(0, seconds)})`),
    }),
    [run]
  );

  const onMessage = useCallback(
    (event: any) => {
      let msg: any;
      try {
        msg = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      if (msg?.type === 'ready') {
        ready.current = true;
        callbacks.current.onReady?.(Math.round((msg.duration || 0) * 1000));
        if (startSeconds > 0) {
          run(`window.__ytSeek && window.__ytSeek(${startSeconds})`);
        }
        if (callbacks.current.playOnReady) {
          run('window.__ytPlay && window.__ytPlay()');
          // A play sent at the very first ready can race the player's own init.
          setTimeout(() => run('window.__ytPlay && window.__ytPlay()'), 600);
        }
      } else if (msg?.type === 'state') {
        const map: Record<number, YtState> = {
          0: 'ended',
          1: 'playing',
          2: 'paused',
          3: 'buffering',
          5: 'cued',
          [-1]: 'unstarted',
        };
        callbacks.current.onState?.(
          map[Number(msg.state)] ?? 'unstarted',
          Math.round((msg.position || 0) * 1000)
        );
      } else if (msg?.type === 'time') {
        callbacks.current.onProgress?.(
          Math.round((msg.position || 0) * 1000),
          Math.round((msg.duration || 0) * 1000)
        );
      } else if (msg?.type === 'error') {
        callbacks.current.onError?.(Number(msg.code) || 0);
      }
    },
    [run, startSeconds]
  );

  useEffect(() => {
    ready.current = false;
  }, [videoId]);

  useEffect(
    () => () => {
      run('window.__ytPause && window.__ytPause()');
    },
    [run]
  );

  return (
    <View style={[styles.frame, { height }]}>
      <WebView
        ref={webRef}
        // The embed page must present the app's own https origin. Using
        // youtube.com here makes YouTube treat it as an off-site embed of
        // itself and refuse playback (error 152).
        source={{ html, baseUrl: 'https://com.livon' }}
        allowsFullscreenVideo={false}
        onMessage={onMessage}
        style={styles.web}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        originWhitelist={['*']}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
      />
    </View>
  );
});

export default YoutubePlayer;

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  web: { flex: 1, backgroundColor: '#000' },
});
