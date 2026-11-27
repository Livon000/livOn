/**
 * @format
 */

// First import on purpose: every id the app generates (message uuids, optimistic
// row ids, local database keys) depends on `crypto.getRandomValues`, and the
// polyfill has to be installed before any module that generates one is loaded.
import 'react-native-get-random-values';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
import { registerBackgroundPushHandler } from './src/pushBackground';

// ---------------------------------------------------------------------------
// Firebase background message handler.
//
// This has to run while the bundle is being evaluated: registering it is what
// tells React Native that a headless task exists for
// 'ReactNativeFirebaseMessagingHeadlessTask'. Without it, a push that arrives
// while the app is closed is silently dropped.
//
// The handler itself shows the notification, because the FCM SDK only does
// that on its own while the app process is already running.
// ---------------------------------------------------------------------------
registerBackgroundPushHandler();

AppRegistry.registerComponent(appName, () => App);
