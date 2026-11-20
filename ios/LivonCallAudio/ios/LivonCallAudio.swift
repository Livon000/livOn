//
//  LivonCallAudio.swift
//  livOn
//
//  The iOS counterpart of android/.../LivonCallAudioModule.kt. React Native
//  WebRTC has no JS surface for the speakerphone switch, so the call screen's
//  SPEAKER pill calls into here.
//
//  Everything is best-effort: if AVAudioSession rejects a change the call
//  still runs on whatever route the system picked.
//

import AVFoundation
import Foundation
import React

@objc(LivonCallAudio)
class LivonCallAudio: NSObject {

  @objc
  static func requiresMainQueueSetup() -> Bool {
    false
  }

  @objc(setSpeakerphoneOn:resolver:rejecter:)
  func setSpeakerphoneOn(
    _ on: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let session = AVAudioSession.sharedInstance()
    do {
      // `.voiceChat` mirrors what WebRTC configures for a call; the Bluetooth
      // option keeps headsets working. Deliberately no `.defaultToSpeaker`:
      // with it, "speaker off" would still play out of the loudspeaker, so the
      // SPEAKER pill could never return to the earpiece.
      try session.setCategory(
        .playAndRecord,
        mode: .voiceChat,
        options: [.allowBluetooth]
      )
      try session.setActive(true)
      try session.overrideOutputAudioPort(on ? .speaker : .none)
      resolve(nil)
    } catch {
      reject("livon_audio_route", error.localizedDescription, error)
    }
  }

  @objc(reset:rejecter:)
  func reset(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.overrideOutputAudioPort(.none)
      try session.setActive(false, options: .notifyOthersOnDeactivation)
      resolve(nil)
    } catch {
      reject("livon_audio_reset", error.localizedDescription, error)
    }
  }
}
