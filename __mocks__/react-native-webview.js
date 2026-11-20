/**
 * react-native-webview resolves a native TurboModule on import, which does not
 * exist under Jest. The component itself is irrelevant to every test that pulls
 * it in (karaoke bubbles drag it along through ChatRoomScreen), so a plain View
 * with the same named export is enough.
 */
const React = require('react');
const { View } = require('react-native');

const WebView = React.forwardRef((props, ref) => React.createElement(View, { ...props, ref }));

module.exports = {
  WebView,
  default: WebView,
  __esModule: true,
};
