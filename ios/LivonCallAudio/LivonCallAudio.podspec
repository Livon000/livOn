Pod::Spec.new do |s|
  s.name             = 'LivonCallAudio'
  s.version          = '1.0.0'
  s.summary          = 'Speakerphone routing for livOn calls.'
  s.description      = 'Tiny AVAudioSession bridge so the iOS call screen can switch between the receiver and the speaker.'
  s.homepage         = 'https://livon.app'
  s.license          = { :type => 'MIT' }
  s.author           = { 'livOn' => 'dev@livon.app' }
  # Local pod: the Podfile references this directory with `:path`, so the
  # source URL is never fetched.
  s.source           = { :git => 'https://livon.app/livon.git', :tag => s.version.to_s }
  s.source_files     = 'ios/**/*.{swift,m,h}'
  s.platform         = :ios, '15.1'
  s.swift_version    = '5.0'
  s.dependency 'React-Core'
end
