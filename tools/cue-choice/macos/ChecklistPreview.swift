// Private off-screen AppKit fixture. No global event posting, AX permission,
// active window, network access or destination rule. All choices are local.
import AppKit
import Darwin
import Foundation

struct Section: Decodable {
    let title: String
    let columns: [String]
    let rows: [[String]]
}
struct Request: Decodable {
    let op: String
    let sections: [Section]?
    let record: String?
    let revision: Int?
    let kind: String?
    let title: String?
    let x, y: Int?
    let deadline: UInt64?
}

@MainActor final class Sheet: NSView {
    override var isOpaque: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.white.setFill()
        dirtyRect.fill()
    }
}

@MainActor final class Preview: NSObject {
    private let canvas = Sheet(frame:NSRect(x:0,y:0,width:920,height:460))
    private var record = ""
    private var sections = [Section]()
    private var revision = 0
    private var buttons = [NSButton]()
    private var done = [[String]]()
    private var receipts = [(NSTextField, NSTextField)]()
    private var active: Section?
    private var columns = [NSTextField]()
    private var cells = [[NSTextField]]()
    private var interrupted = false
    // In pixel mode no state, labels, target rectangles or selection commands
    // cross the pipe. A terminal audit releases the transcript after sealing.
    private let pixels = CommandLine.arguments.dropFirst().elementsEqual(["--pixels"])
    private var locked = false
    private var frames = [[String:Any]]()
    private var raster: (rev:Int, w:Int, h:Int)?

    // Retain one independently rendered raw frame for a single pixel client.
    private var prior: NSBitmapImageRep?

    private func identical(_ a: NSBitmapImageRep, _ b: NSBitmapImageRep) -> Bool {
        guard a !== b, a.pixelsWide == b.pixelsWide, a.pixelsHigh == b.pixelsHigh,
              !a.isPlanar, !b.isPlanar, a.bitsPerPixel == 32, b.bitsPerPixel == 32,
              a.bitsPerSample == 8, b.bitsPerSample == 8,
              a.samplesPerPixel == b.samplesPerPixel, a.hasAlpha == b.hasAlpha,
              a.colorSpace == b.colorSpace, a.bitmapFormat == b.bitmapFormat,
              let x = a.bitmapData, let y = b.bitmapData, x != y else {return false}
        let width = a.pixelsWide * 4
        guard a.bytesPerRow >= width, b.bytesPerRow >= width else {return false}
        for row in 0..<a.pixelsHigh {
            if memcmp(x.advanced(by:row*a.bytesPerRow),y.advanced(by:row*b.bytesPerRow),width) != 0 {
                return false
            }
        }
        return true
    }

    private func label(_ text: String, _ x: Int, _ y: Int, _ width: Int) -> NSTextField {
        let field = NSTextField(labelWithString:text)
        field.frame = NSRect(x:x,y:y,width:width,height:26)
        field.font = .systemFont(ofSize:15)
        canvas.addSubview(field)
        return field
    }

    private func drawControls() {
        canvas.subviews.forEach { $0.removeFromSuperview() }
        canvas.appearance = NSAppearance(named:.aqua)
        buttons = []; columns = []; cells = []; receipts = []
        _ = label(record + "    /    " + (active?.title ?? "Preview"),22,414,860)
        for (i,pair) in done.enumerated() {
            let first = label(pair[0],16+112*i,382,110)
            let second = label(pair[1],16+112*i,364,110)
            first.font = .boldSystemFont(ofSize:12)
            second.font = .systemFont(ofSize:12)
            receipts.append((first,second))
        }
        let titles: [String]
        if let table = active {
            titles = table.rows.map{$0[0]}
            for (j, column) in table.columns.enumerated() {
                columns.append(label(column, 328+j*190, 331, 180))
            }
            for (i,row) in table.rows.enumerated() {
                cells.append(row.dropFirst().enumerated().map{j,v in label(v,328+j*190,284-i*42,180)})
            }
        } else {
            titles = sections.map{$0.title}.filter{ !done.map{$0[0]}.contains($0) }
        }
        for (i, title) in titles.enumerated() {
            let button = NSButton(title:title, target:self, action:#selector(pressed(_:)))
            let y = (active == nil ? 330 : 290)-i*42
            button.frame = NSRect(x:18,y:y,width:270,height:32)
            button.bezelStyle = .rounded
            canvas.addSubview(button)
            buttons.append(button)
        }
        if interrupted { _ = label("Review required",480,50,320) }
        canvas.layoutSubtreeIfNeeded()
    }

    @objc func pressed(_ sender: NSButton) {
        guard !interrupted, buttons.contains(where:{$0 === sender}), sender.isEnabled else {return}
        if let table = active {
            done.append([table.title,sender.title])
            active = nil
        } else {
            guard let target = sections.first(where:{$0.title == sender.title}) else {return}
            active = target
        }
        revision += 1
        drawControls()
    }

    private func state() -> [String:Any] {
        let titles = buttons.map{$0.title}
        let available = active == nil ? titles :
            sections.map{$0.title}.filter{ !done.map{$0[0]}.contains($0) }
        let rows: [[String]] = cells.enumerated().map { i,row in
            [titles[i]] + row.map{$0.stringValue}
        }
        let visible = receipts.map{[$0.0.stringValue, $0.1.stringValue]}
        return ["record":record, "revision":revision, "done":visible, "active":active?.title as Any? ?? NSNull(),
                "available":available, "columns":columns.map{$0.stringValue}, "rows":rows,
                "clear": !interrupted && visible == done && buttons.allSatisfy{$0.isEnabled && !$0.isHidden && $0.superview === canvas}]
    }

    func execute(_ cmd: Request) -> [String:Any] {
        if locked {return ["ok":false]}
        if pixels {
            if frames.isEmpty && cmd.op != "load" {return ["ok":false]}
            if !frames.isEmpty && cmd.op == "load" {return ["ok":false]}
            if cmd.op == "finish" {
                locked = true; prior = nil; raster = nil
                return ["frames":frames]
            }
        }
        switch cmd.op {
        case "load":
            guard let list = cmd.sections, let name = cmd.record, (2...8).contains(list.count),
                  list.allSatisfy({section in
                      (1...3).contains(section.columns.count) && (2...7).contains(section.rows.count)
                      && section.rows.allSatisfy{$0.count == 1+section.columns.count}
                  }) else { return ["ok":false] }
            record = name; sections = list; active = nil; done = []
            revision += 1; interrupted = false; drawControls()
            if pixels {frames.append(state())}
            return ["ok":true]
        case "read":
            guard !pixels else {return ["ok":false]}
            return state()
        case "interrupt":
            guard !interrupted else {return ["ok":false]}
            revision += 1; interrupted = true; drawControls()
            if pixels {frames.append(state())}
            return ["ok":true]
        case "image", "compareImage":
            let compare = cmd.op == "compareImage"
            guard !compare || pixels else {return ["ok":false]}
            guard let rep = canvas.bitmapImageRepForCachingDisplay(in:canvas.bounds) else {return ["ok":false]}
            canvas.cacheDisplay(in: canvas.bounds, to:rep)
            if compare, let old = prior, let last = raster,
               cmd.revision == revision, last.rev == revision, identical(old, rep) {
                return ["revision":revision,"unchanged":true]
            }
            prior = compare ? rep : nil
            guard let png = rep.representation(using:.png,properties:[:]) else {return ["ok":false]}
            if pixels {
                raster = (revision,rep.pixelsWide,rep.pixelsHigh)
                return ["png":png.base64EncodedString(), "revision":revision]
            }
            return ["png":png.base64EncodedString()]
        case "tap":
            guard pixels, !interrupted, let last = raster, last.rev == revision,
                  cmd.revision == revision, cmd.title == nil, cmd.kind == nil,
                  let x = cmd.x, let y = cmd.y, let deadline = cmd.deadline,
                  (0..<last.w).contains(x), (0..<last.h).contains(y) else {return ["ok":false]}
            // Screenshot coordinates start at the top left. AppKit uses points
            // from the bottom left. Hit-test the same private view that rendered.
            let point = NSPoint(x:(CGFloat(x)+0.5)*canvas.bounds.width/CGFloat(last.w),
                                y:canvas.bounds.height-(CGFloat(y)+0.5)*canvas.bounds.height/CGFloat(last.h))
            guard let button = canvas.hitTest(point) as? NSButton,
                  buttons.contains(where:{$0 === button}), button.isEnabled,
                  !button.isHidden, button.superview === canvas,
                  clock_gettime_nsec_np(CLOCK_UPTIME_RAW) < deadline else {return ["ok":false]}
            let before = revision
            raster = nil; prior = nil
            button.performClick(nil)
            if revision == before+1 {frames.append(state())}
            return ["ok":revision == before+1]
        case "press":
            guard !pixels else {return ["ok":false]}
            let matches = buttons.filter{ $0.title.utf8.elementsEqual((cmd.title ?? "").utf8) }
            guard let deadline = cmd.deadline, !interrupted, cmd.revision == revision,
                  cmd.kind == (active == nil ? "open" : "pick"),
                  matches.count == 1, let button = matches.first, button.superview === canvas,
                  button.isEnabled, !button.isHidden,
                  clock_gettime_nsec_np(CLOCK_UPTIME_RAW) < deadline else {return ["ok":false]}
            let before = revision
            button.performClick(nil)
            return ["ok": revision == before+1]
        default:
            return ["ok":false]
        }
    }
}

@main
struct Runner {
    @MainActor static func main() {
        let app = NSApplication.shared
        if app.activationPolicy() != .prohibited { _ = app.setActivationPolicy(.prohibited) }
        guard app.activationPolicy() == .prohibited else {exit(1)}
        app.appearance = NSAppearance(named:.aqua)
        let preview = Preview()
        while let line = readLine() {
            autoreleasepool {
                var result: [String:Any] = ["ok":false]
                if line.utf8.count <= 1048576, let cmd = try? JSONDecoder().decode(Request.self, from:Data(line.utf8)) {
                    result = preview.execute(cmd)
                }
                guard let data = try? JSONSerialization.data(withJSONObject:result) else {exit(1)}
                FileHandle.standardOutput.write(data + Data([10]))
            }
        }
    }
}
