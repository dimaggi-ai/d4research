import ExpoModulesCore
#if canImport(FoundationModels)
import FoundationModels
#endif

// Rewrites a composer draft with Apple's on-device model. JS masks code, paths,
// and composer tokens before calling tidy, and rejects output that loses them.
public final class T3PromptTidyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3PromptTidy")

    Function("isAvailable") { () -> Bool in
      #if canImport(FoundationModels)
      if #available(iOS 26.0, *) {
        return SystemLanguageModel.default.isAvailable
      }
      #endif
      return false
    }

    AsyncFunction("tidy") { (text: String, instructions: String) async throws -> String in
      #if canImport(FoundationModels)
      if #available(iOS 26.0, *) {
        // A fresh session per draft: no transcript carries over between drafts.
        let session = LanguageModelSession(instructions: instructions)
        let response = try await session.respond(
          to: text,
          options: GenerationOptions(sampling: .greedy)
        )
        return response.content
      }
      #endif
      throw PromptTidyUnavailableException()
    }
  }
}

final class PromptTidyUnavailableException: Exception {
  override var reason: String {
    "Apple Intelligence is not available on this device."
  }
}
