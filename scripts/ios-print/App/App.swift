// Prints a page to a Letter PDF with the iPhone's own WebKit, after the page's Print button has done its work. Safari shows
// the same pages in its print preview, as thumbnails too small to read; this keeps them whole.
import SwiftUI
import WebKit

@main struct PrintCheckApp: App {
    var body: some Scene { WindowGroup { Page().ignoresSafeArea() } }
}

struct Page: UIViewRepresentable {
    func makeCoordinator() -> Printer { Printer() }
    func makeUIView(context: Context) -> WKWebView {
        let web = WKWebView(frame: UIScreen.main.bounds)
        web.navigationDelegate = context.coordinator
        web.load(URLRequest(url: URL(string: ProcessInfo.processInfo.environment["PAGE_URL"]!)!))
        return web
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

final class Printer: NSObject, WKNavigationDelegate {
    let out = ProcessInfo.processInfo.environment["PDF_OUT"]!
    var started = false
    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        guard !started else { return }
        started = true
        Task { @MainActor in
            try await Task.sleep(for: .seconds(3))
            // a web view has no print dialog: stand in for window.print, and fire beforeprint as it would
            let js = """
            const t = performance.now();
            await new Promise((done) => {
                window.print = () => { window.dispatchEvent(new Event('beforeprint')); done(); };
                document.querySelector('[data-print-page]').click();
            });
            return Math.round(performance.now() - t);
            """
            var note: String
            do { note = "waited \(try await web.callAsyncJavaScript(js, contentWorld: .page) ?? "?") ms" } catch { note = "failed: \(error)" }
            let renderer = UIPrintPageRenderer()
            renderer.addPrintFormatter(web.viewPrintFormatter(), startingAtPageAt: 0)
            let paper = CGRect(x: 0, y: 0, width: 612, height: 792)
            renderer.setValue(paper, forKey: "paperRect")
            renderer.setValue(paper.insetBy(dx: 18, dy: 18), forKey: "printableRect")
            let data = NSMutableData()
            UIGraphicsBeginPDFContextToData(data, paper, nil)
            let pages = renderer.numberOfPages
            renderer.prepare(forDrawingPages: NSRange(location: 0, length: pages))
            for i in 0..<pages { UIGraphicsBeginPDFPage(); renderer.drawPage(at: i, in: UIGraphicsGetPDFContextBounds()) }
            UIGraphicsEndPDFContext()
            note += ", \(pages) pages"
            if !data.write(toFile: out, atomically: true) { note = "failed: the PDF was not saved" }
            try? note.write(toFile: out + ".txt", atomically: true, encoding: .utf8)
        }
    }
}
