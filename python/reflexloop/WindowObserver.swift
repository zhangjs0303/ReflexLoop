// Foreground, one-window, read-only adapter. Stdout during observation MUST be a
// pipe to the local host. Never log an image, title, pointer event or source PID.
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit

private func note(_ s: String) {
    try? FileHandle.standardError.write(contentsOf: Data((s + "\n").utf8))
}
private func stop(_ code: Int32, _ message: String) -> Never {
    note(message)
    exit(code)
}
private func encode(_ payload: Any) -> Data {
    guard var line = try? JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes]),
          line.count < 32 * 1024 * 1024 else { stop(6, "output-size") }
    line.append(10)
    return line
}
private func send(_ line: Data) {
    do { try FileHandle.standardOutput.write(contentsOf: line) }
    catch { stop(7, "pipe-closed") }
}
private func ms() -> Int { Int(DispatchTime.now().uptimeNanoseconds / 1_000_000) }

private struct Options {
    let id: CGWindowID
    let app: String
    let seconds: Int
    let peek: Bool

    init?(_ args: [String]) {
        var options = [String:String]()
        var it = args.makeIterator()
        while let key = it.next() {
            guard options[key] == nil else { return nil }
            if key == "--peek" { options[key] = "+"; continue }
            guard ["--app", "--window", "--seconds"].contains(key), let value = it.next()
                else { return nil }
            options[key] = value
        }
        guard let id = UInt32(options["--window"] ?? ""), id != 0,
              let app = options["--app"], app.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]{1,254}\z"#,
                                                options: .regularExpression) != nil,
              let seconds = Int(options["--seconds"] ?? ""), (1...3600).contains(seconds)
            else { return nil }
        self.id = id
        self.app = app
        self.seconds = seconds
        peek = options["--peek"] != nil
    }
}

private struct Geometry {
    let frame: CGRect
    let width: Int
    let height: Int

    init?(_ rect: CGRect) {
        guard rect.origin.x.isFinite, rect.origin.y.isFinite,
              (96...32768).contains(rect.width), (96...32768).contains(rect.height) else { return nil }
        let scale = min(1, 1920 / rect.width, 1200 / rect.height)
        width = Int((scale * rect.width).rounded())
        height = Int((scale * rect.height).rounded())
        guard width >= 96 && height >= 96 else { return nil }
        frame = rect
    }

    // CGEvent and CGWindow use the same top-left global point coordinates.
    // Never use an assumed display scale (including on secondary monitors).
    func pixel(_ point: CGPoint) -> (Int, Int)? {
        guard frame.contains(point) else { return nil }
        let x = Int((point.x - frame.minX) * CGFloat(width) / frame.width)
        let y = Int((point.y - frame.minY) * CGFloat(height) / frame.height)
        return (0..<width).contains(x) && (0..<height).contains(y) ? (x, y) : nil
    }
}

private struct Sample {
    let start: Int
    let at: Int
    let image: CGImage
    let preview: [UInt8]

    init?(_ frame: CGImage, start: Int, at: Int) {
        guard at >= start && at-start <= 240 else { return nil }
        self.start = start
        self.at = at
        image = frame
        // A small colour preview gates stable pairs. No training or UI rules.
        guard let ctx = CGContext(data: nil, width: 192, height: 120, bitsPerComponent: 8,
                                  bytesPerRow: 192*4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
              let data = ctx.data else { return nil }
        ctx.interpolationQuality = .medium
        ctx.draw(frame, in: CGRect(x: 0, y: 0, width: 192, height: 120))
        preview = Array(UnsafeBufferPointer(start: data.assumingMemoryBound(to: UInt8.self), count: 192*120*4))
    }

    func png() -> String {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)
              else { stop(6, "image-encode") }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { stop(6, "image-encode") }
        return data.base64EncodedString()
    }

    func similar(_ older: Sample, near: CGPoint? = nil) -> Bool {
        var changed = 0
        let px = Int((near?.x ?? -1) * 192)
        let py = Int((near?.y ?? -1) * 120)
        for i in stride(from: 0, to: preview.count, by: 4) {
            let difference = max(abs(Int(preview[i])-Int(older.preview[i])),
                                 abs(Int(preview[i+1])-Int(older.preview[i+1])),
                                 abs(Int(preview[i+2])-Int(older.preview[i+2])))
            if difference > 16 {
                changed += 1
                if changed > 230 { return false }
                if near != nil && abs((i/4)%192 - px) <= 4 && abs(i/(192*4) - py) <= 4 {
                    return false
                }
            }
        }
        return true
    }
}

// Pure observation gate. A generation change invalidates a screenshot that was
// in flight across focus, click, drag or cancellation. No target-specific boxes.
private struct Click {
    let before: Sample
    let down: Int
    let point: CGPoint
    var up: Int?
}
private enum Output {
    case peek(Sample)
    case action(Click, Sample)
}
private struct Gate {
    let geometry: Geometry
    let allowPeek: Bool
    let quiet: Int
    var generation = 0
    var latest: Sample?
    var previous: Sample?
    var pending: Click?
    var shown: [UInt8]?
    var lastPeek = -1000
    var coolUntil = 0

    mutating func clear() {
        generation += 1
        latest = nil
        previous = nil
        pending = nil
        shown = nil
    }
    mutating func cancel(_ now: Int) {
        clear()
        coolUntil = now + quiet
    }
    func normalized(_ p: CGPoint) -> CGPoint {
        let r = geometry.frame
        return CGPoint(x: (p.x-r.minX)/r.width, y: (p.y-r.minY)/r.height)
    }
    mutating func down(_ p: CGPoint, _ t: Int) {
        guard pending == nil, t >= coolUntil, geometry.pixel(p) != nil,
              let a = previous, let b = latest, b.at < t, t-b.at <= 245,
              (50...300).contains(b.at-a.at), b.similar(a, near: normalized(p))
            else { cancel(t); return }
        clear()
        pending = Click(before: b, down: t, point: p)
    }
    mutating func up(_ p: CGPoint, _ t: Int) {
        guard let c = pending, c.up == nil, (0...450).contains(t-c.down),
              geometry.pixel(p) != nil, hypot(p.x-c.point.x, p.y-c.point.y) <= 3
            else { cancel(t); return }
        generation += 1
        pending?.up = t
    }
    mutating func push(_ s: Sample, _ token: Int) -> Output? {
        guard token == generation, s.start >= coolUntil else { return nil }
        if let c = pending {
            if s.at-c.down > 2000 { cancel(s.at); return nil }
            guard let up = c.up, s.start >= up+120 else { return nil }
        }
        previous = latest
        latest = s
        guard let a = previous, (50...300).contains(s.at-a.at) else { return nil }
        if let c = pending, let up = c.up, s.at >= up+quiet,
           s.similar(a, near: normalized(c.point)) {
            pending = nil
            return .action(c, s)
        }
        guard pending == nil, allowPeek, s.at-lastPeek >= 1000, s.similar(a),
              shown != s.preview else { return nil }
        shown = s.preview
        lastPeek = s.at
        return .peek(s)
    }
}

private func packet(_ output: Output, _ g: Geometry, _ options: Options, _ pid: pid_t) -> Data? {
    var payload: [String:Any] = ["window":options.id, "app":options.app, "pid":pid,
                                 "width":g.width, "height":g.height]
    switch output {
    case .peek(let s):
        payload["before_ms"] = s.at
        payload["peek"] = s.png()
    case .action(let c, let s):
        guard let (x,y) = g.pixel(c.point) else { return nil }
        payload["x"] = x
        payload["y"] = y
        payload["before_ms"] = c.before.at
        payload["down_ms"] = c.down
        payload["after_ms"] = s.at
        payload["before"] = c.before.png()
        payload["after"] = s.png()
    }
    return encode(payload)
}

private enum Visibility {
    case visible, covered, changed

    // Front-to-back metadata only. Never capture an occluding window.
    static func check(_ windows: [[String:Any]], id: CGWindowID, pid: pid_t, target: CGRect) -> Visibility {
        for v in windows {
            guard let n = v[kCGWindowNumber as String] as? UInt32,
                  let ownerPID = v[kCGWindowOwnerPID as String] as? pid_t,
                  let layer = v[kCGWindowLayer as String] as? Int,
                  let b = v[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: b)
                else { return .covered }
            if n == id {
                guard ownerPID == pid && layer == 0 && rect == target else { return .changed }
                guard (v[kCGWindowAlpha as String] as? Double ?? 0) == 1,
                      (v[kCGWindowSharingState as String] as? Int ?? 0) > 0 else { return .covered }
                return .visible
            }
            if ownerPID == pid && layer == 0 { return .covered }
            if layer >= 0 && rect.intersects(target) && (v[kCGWindowAlpha as String] as? Double ?? 1) > 0 {
                return .covered
            }
        }
        return .covered
    }
}

@available(macOS 14.2, *)
private final class Observer {
    let options: Options
    let pid: pid_t
    let owner: NSRunningApplication
    let end: Int
    let filter: SCContentFilter
    let config = SCStreamConfiguration()
    var gate: Gate
    var active = false
    var busy = false
    var started = 0
    var tap: CFMachPort?
    var ticks: Timer?
    var watcher: NSObjectProtocol?

    init(window: SCWindow, options: Options) {
        guard let app = window.owningApplication, app.processID > 0, app.bundleIdentifier == options.app,
              window.windowID == options.id, window.windowLayer == 0, window.isOnScreen,
              let owner = NSRunningApplication(processIdentifier: app.processID),
              owner.bundleIdentifier == options.app, let shape = Geometry(window.frame)
            else { stop(5, "window-identity") }
        self.options = options
        self.owner = owner
        pid = app.processID
        end = ms() + 1000*options.seconds
        gate = Gate(geometry: shape, allowPeek: options.peek,
                    quiet: max(400, Int(ceil(NSEvent.doubleClickInterval*1000))))
        filter = SCContentFilter(desktopIndependentWindow: window)
        config.width = shape.width
        config.height = shape.height
        config.scalesToFit = true
        config.preservesAspectRatio = false
        config.showsCursor = false
        config.capturesAudio = false
        config.includeChildWindows = false
        config.ignoreShadowsSingleWindow = true
        config.shouldBeOpaque = true
    }

    func invalidate() {
        if active { note("paused") }
        active = false
        gate.clear()
    }

    func foreground() -> Bool {
        guard !owner.isTerminated, owner.bundleIdentifier == options.app else { stop(5, "target-ended") }
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, !owner.isHidden,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                       kCGNullWindowID) as? [[String: Any]]
            else { return false }
        let target = gate.geometry.frame
        // A window can be flagged on-screen while partly beyond a display edge.
        var display: CGDirectDisplayID = 0
        var count: UInt32 = 0
        guard CGGetDisplaysWithRect(target, 1, &display, &count) == .success, count == 1,
              CGDisplayBounds(display).contains(target) else { return false }
        switch Visibility.check(windows, id:options.id, pid:pid, target:target) {
        case .visible: return true
        case .covered: return false
        case .changed: stop(5, "target-changed")
        }
    }

    func input(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { stop(4, "mouse-disabled") }
        if type == .leftMouseDragged { gate.cancel(ms()); return }
        guard active, gate.geometry.pixel(event.location) != nil, foreground() else { invalidate(); return }
        let t = Int(event.timestamp/1_000_000)
        guard (0...140).contains(ms()-t), event.getIntegerValueField(.mouseEventClickState) <= 1,
              event.flags.intersection([.maskCommand,.maskControl,.maskAlternate,.maskShift]).isEmpty
            else { gate.cancel(ms()); return }
        switch type {
        case .leftMouseDown: gate.down(event.location,t)
        case .leftMouseUp: gate.up(event.location,t)
        default: gate.cancel(t)
        }
    }

    func publish(_ output: Output) {
        guard let line = packet(output, gate.geometry, options, pid) else { return }
        guard let tap = tap, CGEvent.tapIsEnabled(tap:tap), CGPreflightListenEventAccess()
            else { stop(4, "mouse-disabled") }
        guard CGPreflightScreenCaptureAccess() else { stop(3, "screen-unavailable") }
        guard ms() < end, foreground() else { invalidate(); return }
        send(line)
    }

    func tick() {
        let t = ms()
        if t >= end { stop(0, "finished") }
        if getppid() == 1 { stop(7, "parent-ended") }
        guard let tap = tap, CGEvent.tapIsEnabled(tap:tap) else { stop(4, "mouse-disabled") }
        if busy {
            if t-started > 2000 { stop(6, "capture-timeout") }
            return
        }
        guard foreground() else { invalidate(); return }
        guard CGPreflightScreenCaptureAccess() else { stop(3, "screen-unavailable") }
        if !active { note("observing") }
        active = true
        busy = true
        started = t
        let token = gate.generation
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
            DispatchQueue.main.async {
                self.busy = false
                guard self.gate.generation == token else { return }
                guard ms() < self.end, self.foreground() else { self.invalidate(); return }
                guard let image = image, error == nil,
                      image.width == self.gate.geometry.width, image.height == self.gate.geometry.height
                    else { stop(6, "capture-failed") }
                guard let sample = Sample(image,start:t,at:ms()) else { self.invalidate(); return }
                if let packet = self.gate.push(sample,token) { self.publish(packet) }
            }
        }
    }

    func run() {
        let types: [CGEventType] = [.leftMouseDown,.leftMouseUp,.leftMouseDragged]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        guard let port = CGEvent.tapCreateForPid(pid: pid, place: .tailAppendEventTap, options: .listenOnly,
            eventsOfInterest: mask, callback: { _, type, event, context in
                if let context = context {
                    Unmanaged<Observer>.fromOpaque(context).takeUnretainedValue().input(type,event)
                }
                return Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque()),
              let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault,port,0)
            else { stop(4, "mouse-unavailable") }
        tap = port
        CFRunLoopAddSource(CFRunLoopGetMain(),source,.commonModes)
        watcher = NSWorkspace.shared.notificationCenter.addObserver(
            forName:NSWorkspace.didActivateApplicationNotification,object:nil,queue:.main
        ) { [weak self] _ in self?.invalidate() }
        // The timer owns the observer while the process is active.
        ticks = Timer.scheduledTimer(withTimeInterval:0.10,repeats:true) { _ in self.tick() }
        note("waiting-for-window")
    }
}

private func selfTest() {
    // In-memory tests only. Never touch permissions, input, or any live application.
    precondition(Options(["--window","8","--seconds","30","--app","org.example.app","--peek"])?.peek == true)
    precondition(Options(["--seconds","30","--window","8","--app","org.example.app"])?.peek == false)
    let opt = ["--window","8","--app","org.example.app"]
    precondition(Options(opt) == nil)
    for bad in ["0","-1","3601","10.1","NaN"] {
        precondition(Options(opt + ["--seconds",bad]) == nil)
    }
    precondition(Options(opt + ["--seconds","30","--peek","--peek"]) == nil)
    precondition(Options(["--window","8","--seconds","30"]) == nil)
    precondition(Options(["--window","8","--seconds","30","--app","org.hidden\n"]) == nil)
    precondition(Geometry(CGRect(x:0,y:0,width:90,height:200)) == nil)
    let shape = Geometry(CGRect(x:-2300,y:25,width:2304,height:1440))!
    precondition(shape.width == 1920 && shape.height == 1200)
    precondition(shape.pixel(CGPoint(x:4,y:60)) == nil)
    precondition(shape.pixel(CGPoint(x:-1148,y:745))!.0 == 960)
    precondition(shape.pixel(CGPoint(x:-1148,y:745))!.1 == 600)
    func window(_ id: UInt32, _ pid: pid_t, _ rect: CGRect, sharing: Int = 1) -> [String:Any] {
        [kCGWindowNumber as String:NSNumber(value:id), kCGWindowOwnerPID as String:NSNumber(value:pid),
         kCGWindowLayer as String:0, kCGWindowBounds as String:rect.dictionaryRepresentation,
         kCGWindowSharingState as String:sharing,kCGWindowAlpha as String:1.0]
    }
    func visibility(_ rows: [[String:Any]]) -> Visibility {
        Visibility.check(rows,id:8,pid:14,target:shape.frame)
    }
    let selected = window(8,14,shape.frame)
    let above = window(9,15,shape.frame.insetBy(dx:30,dy:30))
    let disjoint = window(9,15,shape.frame.offsetBy(dx:3000,dy:0))
    precondition(visibility([selected,above]) == .visible)
    precondition(visibility([disjoint,selected]) == .visible)
    precondition(visibility([above,selected]) == .covered)
    precondition(visibility([[:],selected]) == .covered)
    precondition(visibility([window(9,14,shape.frame.offsetBy(dx:3000,dy:0)),selected]) == .covered)
    precondition(visibility([window(8,14,shape.frame,sharing:0)]) == .covered)
    precondition(visibility([window(8,15,shape.frame)]) == .changed)
    precondition(visibility([window(8,14,shape.frame.offsetBy(dx:1,dy:0))]) == .changed)
    let pixel = CGPoint(x:-1148,y:745)
    let ctx = CGContext(data:nil, width:192, height:120, bitsPerComponent:8, bytesPerRow:768,
                        space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
    func sample(_ t: Int, bright: Bool = false) -> Sample {
        ctx.setFillColor(gray:bright ? 1 : 0,alpha:1)
        ctx.fill(CGRect(x:0,y:0,width:192,height:120))
        return Sample(ctx.makeImage()!,start:t-10,at:t)!
    }
    func ready(_ peek: Bool = false) -> Gate {
        var gate = Gate(geometry:shape, allowPeek:peek, quiet:400)
        precondition(gate.push(sample(100),0) == nil)
        let out = gate.push(sample(200),0)
        precondition((out != nil) == peek)
        return gate
    }
    var gate = ready()
    gate.down(pixel,250)
    gate.up(pixel,270)
    let token = gate.generation
    precondition(gate.push(sample(375),token) == nil)
    precondition(gate.push(sample(500),token) == nil)
    precondition(gate.push(sample(620,bright:true),token) == nil)
    guard case .action(let click, let after)? = gate.push(sample(720,bright:true),token)
        else { fatalError("Missing verified pair") }
    precondition(click.before.at == 200 && click.down == 250 && after.at == 720)
    precondition(click.before.png() != after.png() && gate.pending == nil)
    gate = ready()
    gate.down(pixel,250)
    gate.up(pixel,270)
    gate.down(pixel,310)
    gate.up(pixel,320)
    precondition(gate.pending == nil && gate.latest == nil)
    gate = ready()
    gate.down(pixel,250)
    gate.up(CGPoint(x:pixel.x+6,y:pixel.y),270)
    precondition(gate.pending == nil)
    gate = ready()
    gate.down(pixel,460)
    precondition(gate.pending == nil)
    gate = ready()
    gate.down(pixel,240)
    gate.up(pixel,700)
    precondition(gate.pending == nil)
    gate = ready()
    gate.down(pixel,230)
    gate.up(pixel,240)
    precondition(gate.push(sample(2300),gate.generation) == nil && gate.pending == nil)
    gate = ready()
    _ = gate.push(sample(300,bright:true),0)
    gate.down(pixel,345)
    precondition(gate.pending == nil)
    gate = ready()
    gate.down(pixel,250)
    gate.clear()
    precondition(gate.push(sample(390),0) == nil && gate.latest == nil && gate.pending == nil)
    gate = ready(true)
    precondition(gate.push(sample(320,bright:true),0) == nil)
    precondition(gate.push(sample(460,bright:true),0) == nil)
    _ = gate.push(sample(1150,bright:true),0)
    guard case .peek? = gate.push(sample(1250,bright:true),0) else { fatalError("Missing preview") }
    _ = gate.push(sample(2200,bright:true),0)
    precondition(gate.push(sample(2350,bright:true),0) == nil)
    send(encode(["ok":true]))
}

@available(macOS 14.2, *)
private func main(_ args: [String]) {
    if args == ["--check"] {
        send(encode(["screen":CGPreflightScreenCaptureAccess(), "mouse":CGPreflightListenEventAccess()]))
        return
    }
    let options = Options(args)
    let list = args == ["--list"]
    guard list || options != nil else { stop(2, "usage") }
    if !list {
        var sb = stat()
        guard fstat(STDOUT_FILENO, &sb) == 0 && (sb.st_mode & S_IFMT) == S_IFIFO
            else { stop(7, "pipe-required") }
    }
    guard CGPreflightScreenCaptureAccess() else { stop(3, "screen-unavailable") }
    guard list || CGPreflightListenEventAccess() else { stop(4, "mouse-unavailable") }
    signal(SIGPIPE,SIG_IGN)
    let watchdog = DispatchWorkItem { stop(6, "startup-timeout") }
    DispatchQueue.global().asyncAfter(deadline:.now()+10,execute:watchdog)
    SCShareableContent.getExcludingDesktopWindows(true,onScreenWindowsOnly:true) { data, error in
        DispatchQueue.main.async {
            watchdog.cancel()
            guard let data = data, error == nil else { stop(6, "windows-unavailable") }
            if let options = options {
                guard let win = data.windows.first(where: { $0.windowID == options.id }) else {
                    stop(5, "window-missing")
                }
                DispatchQueue.global().asyncAfter(deadline:.now()+Double(options.seconds)+1) {
                    stop(6, "observer-timeout")
                }
                Observer(window:win,options:options).run()
            } else {
                let windows: [[String:Any]] = data.windows.compactMap { w in
                    guard w.windowLayer == 0, w.isOnScreen, let app = w.owningApplication,
                          app.processID > 0, !app.bundleIdentifier.isEmpty,
                          Geometry(w.frame) != nil else { return nil }
                    return ["id":w.windowID,"owner":app.applicationName,"pid":app.processID,
                            "width":Int(w.frame.width),"height":Int(w.frame.height),
                            "app":app.bundleIdentifier]
                }
                send(encode(windows))
                exit(0)
            }
        }
    }
    RunLoop.main.run()
    stop(6,"runloop-ended")
}

#if !MOTOR_SYNTHETIC_TEST
if Array(CommandLine.arguments.dropFirst()) == ["--self-test"] {
    selfTest()
} else if #available(macOS 14.2, *) {
    main(Array(CommandLine.arguments.dropFirst()))
} else { stop(6,"requires-macos-14.2") }
#endif
