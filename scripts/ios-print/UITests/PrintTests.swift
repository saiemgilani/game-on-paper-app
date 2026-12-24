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

    func safariPrint(_ name: String, _ path: String) {
        safari.launch()
        XCUIDevice.shared.system.open(URL(string: base + path)!)
        let button = safari.webViews.buttons["Print"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 60), "no Print button on \(path)")
        sleep(6)
        shot("\(name)-0-page")
        for _ in 0..<6 where !button.isHittable { safari.swipeUp(velocity: .slow) }
        for round in 1...2 {
            let t = Date()
            button.tap()
            // the print sheet's own controls, not the page's button
            let sheet = safari.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] 'Printer' OR label CONTAINS[c] 'Paper Size' OR label == 'Options'")).firstMatch
            let opened = sheet.waitForExistence(timeout: 15)
            note("\(name) tap \(round): print sheet \(opened ? "opened" : "did NOT open") after \(String(format: "%.1f", Date().timeIntervalSince(t))) s")
            sleep(3)
            shot("\(name)-\(round)-sheet")
            try? safari.debugDescription.write(toFile: "\(out)/\(name)-\(round)-tree.txt", atomically: true, encoding: .utf8)
            XCTAssertTrue(opened, "the print sheet did not open on \(path), tap \(round)")
            guard opened else { return }
            if round == 1 {
                let mid = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.75))
                for i in 1...3 { mid.press(forDuration: 0.05, thenDragTo: safari.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.75))); sleep(1); shot("\(name)-1-sheet-swipe\(i)") }
            }
            for label in ["Cancel", "Close", "close"] where safari.buttons[label].firstMatch.exists { safari.buttons[label].firstMatch.tap(); break }
            sleep(2)
            shot("\(name)-\(round)-after")
        }
    }

    func pdf(_ name: String, _ path: String) {
        let app = XCUIApplication()
        let file = "\(out)/\(name).pdf"
        app.launchEnvironment = ["PAGE_URL": base + path, "PDF_OUT": file]
        app.launch()
        for _ in 0..<90 where !FileManager.default.fileExists(atPath: file + ".txt") { sleep(1) }
        let text = try? String(contentsOfFile: file + ".txt", encoding: .utf8)
        note("\(name) PDF: \(text ?? "never written")")
        XCTAssertNotNil(text)
    }

    func test1BasketballSafari() { safariPrint("basketball", "/mbb/game/401820775") }
    func test2FootballSafari() { safariPrint("football", "/game/401752696") }
    func test3BasketballPDF() { pdf("basketball-iphone", "/mbb/game/401820775") }
    func test4FootballPDF() { pdf("football-iphone", "/game/401752696") }
}
