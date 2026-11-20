#import <React/RCTBridgeModule.h>

// Exposes the Swift class above to React Native. The selector names must match
// `@objc(...)` annotations in LivonCallAudio.swift, which in turn match the
// Android module's JS surface (setSpeakerphoneOn / reset).
@interface RCT_EXTERN_MODULE(LivonCallAudio, NSObject)

RCT_EXTERN_METHOD(setSpeakerphoneOn:(BOOL)on
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(reset:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
