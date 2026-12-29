import BackgroundTasks
import Network
import UIKit
import WebKit

/// Keeps the page alive as long as iOS allows, so coming back to Kite finds it as it was left.
///
/// iOS freezes an app seconds after it's left, and throws frozen apps away when memory runs short, the big ones first.
/// So the page works on for a moment to finish what it was doing, gives back the memory it can spare, and
/// catches up on messages whenever iOS grants the app some time. See src/background.ts for the page's half.
@MainActor
final class Background {
    private static let refresh = (Bundle.main.bundleIdentifier ?? "app.kite.matrix") + ".refresh"
    private static weak var current: Background?

    private weak var webView: WKWebView?
    private var leaving: UIBackgroundTaskIdentifier = .invalid
    private let network = NWPathMonitor()
    private var route: String?
    private var telling: Task<Void, Never>?

    init(webView: WKWebView) {
        self.webView = webView
        Self.current = self
        let centre = NotificationCenter.default
        centre.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
        centre.addObserver(self, selector: #selector(returned), name: UIApplication.willEnterForegroundNotification, object: nil)
        watchNetwork()
        centre.addObserver(self, selector: #selector(memoryIsShort), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
    }

    /// WebKit doesn't tell the page when the way to the internet changes, only when there is none at all.
    private func watchNetwork() {
        network.pathUpdateHandler = { [weak self] path in
            // A VPN that drops and comes back shows here as well, as one of the interfaces.
            let route = "\(path.status) \(path.isExpensive) " + path.availableInterfaces.map(\.name).joined(separator: " ") + " \(path.gateways)"
            Task { @MainActor in self?.changed(to: route, usable: path.status == .satisfied) }
        }
        network.start(queue: .main)
    }

    private func changed(to new: String, usable: Bool) {
        defer { route = new }
        guard route != nil, route != new, usable else { return }
        // Changes come in bursts while iOS and the VPN sort themselves out.
        telling?.cancel()
        telling = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            self?.run("networkChanged") {}
        }
    }

    /// Must run before the app has finished launching.
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refresh, using: .main) { task in
            MainActor.assumeIsolated {
                schedule()
                // Without a page, iOS started the app only for this. Starting everything would take longer than it allows.
                guard let page = current else { return task.setTaskCompleted(success: true) }
                var finished = false
                let finish = { (ok: Bool) in
                    if finished { return }
                    finished = true
                    task.setTaskCompleted(success: ok)
                }
                task.expirationHandler = { finish(false) }
                page.run("catchUp") { finish(true) }
            }
        }
    }

    /// iOS gives about 30 seconds for this and grows stingy with apps that use more.
    static func pushed(left: Int?, then finished: @escaping @MainActor () -> Void) {
        guard let page = current else { return finished() }
        var answered = false
        let finish: @MainActor () -> Void = {
            if answered { return }
            answered = true
            finished()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { finish() }
        page.run("pushed", with: left, then: finish)
    }

    static var hasPage: Bool { current?.webView != nil }
    /// Lets the page carry out what was done on notifications, see Answers.swift.
    static func answer(then finished: @escaping @MainActor () -> Void) {
        guard let page = current else { return finished() }
        page.run("answer", then: finished)
    }

    /// Asks for time in a quarter of an hour. When it comes is up to iOS: more often for apps that are used a lot.
    private static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: refresh)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    @objc private func left() {
        Self.schedule()
        guard leaving == .invalid else { return }
        leaving = UIApplication.shared.beginBackgroundTask(withName: "Leaving") { [weak self] in self?.done() }
        run("leave") { [weak self] in self?.done() }
    }

    @objc private func returned() { done() }

    @objc private func memoryIsShort() {
        URLCache.shared.removeAllCachedResponses()
        run("free") {}
    }

    private func done() {
        guard leaving != .invalid else { return }
        UIApplication.shared.endBackgroundTask(leaving)
        leaving = .invalid
    }

    /// WebKit keeps the page running for as long as a call into it hasn't returned.
    private func run(_ what: String, with value: Int? = nil, then finished: @escaping @MainActor () -> Void) {
        guard let webView else { return finished() }
        webView.callAsyncJavaScript("await window.kiteBackground?.[what]?.(value ?? undefined)", arguments: ["what": what, "value": value.map { $0 as Any } ?? NSNull()], in: nil, in: .page) { _ in finished() }
    }
}
