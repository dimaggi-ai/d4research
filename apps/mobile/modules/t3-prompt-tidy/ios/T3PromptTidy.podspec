Pod::Spec.new do |s|
  s.name           = 'T3PromptTidy'
  s.version        = '1.0.0'
  s.summary        = 'On-device composer draft cleanup for d4research mobile.'
  s.description    = 'Rewrites composer drafts with the Apple Intelligence on-device model.'
  s.author         = 'd4research'
  s.homepage       = 'https://github.com/dimaggi-ai/d4research'
  s.platforms      = {
    :ios => '18.0',
  }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # The app still supports iOS 18, where FoundationModels does not exist.
  s.weak_frameworks = 'FoundationModels'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
