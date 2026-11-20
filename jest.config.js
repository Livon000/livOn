module.exports = {
  preset: '@react-native/jest-preset',
  // These ship untranspiled ESM and must go through babel
  transformIgnorePatterns: [
    'node_modules/(?!(?:@react-native|react-native|react-native-webview|react-native-video|@react-navigation|react-native-screens|react-native-safe-area-context|@react-native-async-storage|react-native-image-picker|react-native-url-polyfill|@supabase|@revopush)/)',
  ],
  setupFiles: ['<rootDir>/jest.setup.js'],
};
