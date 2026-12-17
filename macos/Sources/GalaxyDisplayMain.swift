import AppKit

@main struct GalaxyApp {
    @MainActor static func main() {
        let application = NSApplication.shared
#if DEBUG && STORE_BUILD
        // The hosted XCTest installs its local StoreKit session before the first
        // StoreKit request. The normal delegate would otherwise start it at launch.
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil {
            application.run()
            return
        }
#endif
#if STORE_BUILD || DIRECT_BUILD
        let delegate = MenuBarController()
#else
        let delegate = MenuBarController(session: Session(), guide: SetupGuide())
#endif
        application.delegate = delegate
        withExtendedLifetime(delegate) { application.run() }
    }
}
