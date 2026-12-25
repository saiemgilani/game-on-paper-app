// Taps Print on a game page in Mobile Safari and photographs what opens. Findings go to /tmp/ios-print on the Mac.
import XCTest

final class PrintTests: XCTestCase {
    let out = "/tmp/ios-print"
    let base = "http://127.0.0.1:4321"
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")

    override func setUp() { continueAfterFailure = true }

    func shot(_ name: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(name).png")) }
    func note(_ line: String) {
        let path = "\(out)/notes.txt"
        if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
        let h = FileHandle(forWritingAtPath: path)!; h.seekToEndOfFile(); h.write((line + "\n").data(using: .utf8)!); try? h.close()
    }

    /// Safari's first-run tips cover the page, and a print sheet can't open over one
    func dismissTips() {
        for id in ["xmark.circle.fill"] where safari.buttons[id].firstMatch.exists { safari.buttons[id].firstMatch.tap(); note("dismissed a Safari tip"); sleep(1) }
    }

    func log() -> String { (try? String(contentsOfFile: "\(out)/mock.log", encoding: .utf8)) ?? "" }
    func loads(_ path: String) -> Int { log().components(separatedBy: "/beat?load=\(path)&").count - 1 }

    /// Waits for the page's own load report (patch.mjs) and then for its requests to stop, without looking at the screen: each
    /// look makes Safari describe the whole page, and on a phone that has only just started that slows the load itself until
    /// XCTest gives up with "Timed out while evaluating UI query" (2 of 3 runs, always the first page, before Print was tapped)
    func waitForLoad(_ path: String, after before: Int) {
        let t = Date()
        while loads(path) == before && Date().timeIntervalSince(t) < 180 { sleep(1) }
        let loaded = loads(path) > before, at = Date().timeIntervalSince(t)
        var size = -1, still = 0
        while still < 10 && Date().timeIntervalSince(t) < 240 {
            let now = log().utf8.count
            still = now == size ? still + 1 : 0
            size = now
            sleep(1)
        }
        note("\(path): \(loaded ? "loaded in \(Int(at)) s" : "no load report in 180 s")")
    }

    func safariPrint(_ name: String, _ path: String, rounds: Int = 1, pages: Int = 0) {
        safari.launch()
        let before = loads(path)
        XCUIDevice.shared.system.open(URL(string: base + path)!)
        waitForLoad(path, after: before)
        let button = safari.webViews.buttons["Print"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 60), "no Print button on \(path)")
        // loaded: the toolbar's stop button is reload again
        _ = safari.buttons["ReloadButton"].waitForExistence(timeout: 60)
        sleep(5)
        dismissTips()
        shot("\(name)-0-page")
        for round in 1...rounds {
            let t = Date()
            button.tap()
            // the print sheet's own controls, not the page's button
            let sheet = safari.staticTexts["Paper Size"].firstMatch
            let blocked = safari.buttons["Allow"].firstMatch
            var opened = sheet.waitForExistence(timeout: 12)
            if !opened && blocked.exists {
                shot("\(name)-\(round)-asked")
                blocked.tap()
                opened = sheet.waitForExistence(timeout: 12)
                note("\(name) tap \(round): Safari asked first (blocked from automatically printing), then Allow")
            }
            note("\(name) tap \(round): print sheet \(opened ? "opened" : "did NOT open") within \(String(format: "%.1f", Date().timeIntervalSince(t))) s (the test's own polling included)")
            sleep(3)
            shot("\(name)-\(round)-sheet")
            if !opened { try? safari.debugDescription.write(toFile: "\(out)/\(name)-\(round)-tree.txt", atomically: true, encoding: .utf8) }
            XCTAssertTrue(opened, "the print sheet did not open on \(path), tap \(round)")
            guard opened else { return }
            if round == 1 && pages > 0 {
                for i in 1...pages {
                    safari.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.75)).press(forDuration: 0.05, thenDragTo: safari.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.75)))
                    sleep(1)
                    shot("\(name)-1-sheet-swipe\(String(format: "%02d", i))")
                }
            }
            safari.coordinate(withNormalizedOffset: CGVector(dx: 0.095, dy: 0.12)).tap()
            sleep(2)
        }
    }

    func pdf(_ name: String, _ path: String) {
        let app = XCUIApplication()
        let file = "\(out)/\(name).pdf"
        for old in [file, file + ".txt"] { try? FileManager.default.removeItem(atPath: old) }
        app.launchEnvironment = ["PAGE_URL": base + path, "PDF_OUT": file]
        app.launch()
        for _ in 0..<90 where !FileManager.default.fileExists(atPath: file + ".txt") { sleep(1) }
        let text = try? String(contentsOfFile: file + ".txt", encoding: .utf8)
        note("\(name) PDF: \(text ?? "never written")")
        XCTAssertTrue(text?.hasPrefix("waited") == true && text?.hasSuffix(", 0 pages") == false, "\(name): \(text ?? "no PDF")")
    }

    // basketball first: the one order in which Safari, just installed, once never opened its print sheet
    func test1BasketballSafari() { safariPrint("basketball-first", "/mbb/game/401820775", pages: 5) }
    func test2FootballSafari() { safariPrint("football", "/game/401752696", rounds: 2) }
    func test3BasketballSafari() { safariPrint("basketball", "/mbb/game/401820775", pages: 5) }
    func test4BasketballPDF() { pdf("basketball-iphone", "/mbb/game/401820775") }
    func test5FootballPDF() { pdf("football-iphone", "/game/401752696") }
}
