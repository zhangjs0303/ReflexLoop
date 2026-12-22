// One PNG on stdin, one JSON object on stdout. Optional --worker framing
// below. No paths, desktop capture, or retained images between requests.
import Foundation
import ImageIO
import Vision
import zlib

private let maxBytes = 8 * 1024 * 1024
private let maxPixels = 8 * 1024 * 1024
private let maxSide = 8192

private enum Failure: String, Error {
    case invalid = "invalid_png", tooLarge = "image_too_large", failed = "ocr_failed"
}

private struct Line: Encodable {
    let text: String
    let confidence: Float
    let x, y, width, height: Int
}

private struct Frame: Encodable {
    let width, height: Int
    let lines: [Line]
}

// ImageIO can substitute a blank image for corrupt IDAT data. Verify that
// inflation produces exactly the declared scanlines, with a bounded buffer.
private func checkRaster(_ idat: Data, _ header: Data, _ w: Int, _ h: Int) throws {
    let depth = Int(header[24]), color = Int(header[25])
    guard let channels = [0: 1, 2: 3, 3: 1, 4: 2, 6: 4][color],
          [1, 2, 4, 8, 16].contains(depth), !idat.isEmpty,
          header[26] == 0, header[27] == 0, header[28] <= 1 else { throw Failure.invalid }
    // Either plain rows, or the seven Adam7 passes (x, y, dx, dy).
    let passes = header[28] == 0 ? [(0, 0, 1, 1)] : [
        (0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
        (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)
    ]
    var rows = [Int]()
    for (x, y, dx, dy) in passes where x < w && y < h {
        let pixels = (w - x + dx - 1) / dx
        let bytes = 1 + (pixels * depth * channels + 7) / 8
        rows.append(contentsOf: repeatElement(bytes, count: (h - y + dy - 1) / dy))
    }
    var raw = Data(count: rows.reduce(0, +))
    var written = UInt(raw.count), consumed = UInt(idat.count)
    let status = raw.withUnsafeMutableBytes { dst in
        idat.withUnsafeBytes { src in
            uncompress2(dst.bindMemory(to: UInt8.self).baseAddress, &written,
                        src.bindMemory(to: UInt8.self).baseAddress, &consumed)
        }
    }
    guard status == Z_OK, written == raw.count, consumed == idat.count else { throw Failure.invalid }
    var start = 0
    for bytes in rows {
        guard raw[start] <= 4 else { throw Failure.invalid }
        start += bytes
    }
}

private func readPNG(_ input: Data) throws -> CGImage {
    func word(_ i: Int) -> Int {
        input[i..<(i + 4)].reduce(0) { ($0 << 8) | Int($1) }
    }
    guard input.count >= 33, input.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
          word(8) == 13, word(12) == 0x49484452 else { throw Failure.invalid } // IHDR
    let w = word(16), h = word(20)
    guard w > 0, h > 0 else { throw Failure.invalid }
    guard w <= maxSide, h <= maxSide, w * h <= maxPixels else { throw Failure.tooLarge }

    // Check framing before decoding. Pass through pixel data and transparency
    // only, so compressed metadata and orientation tags cannot affect the frame.
    var png = input.prefix(8), idat = Data()
    var offset = 8
    var ended = false
    while offset + 12 <= input.count {
        let size = word(offset), end = offset + 12 + size
        guard end <= input.count else { throw Failure.invalid }
        let crc = input.withUnsafeBytes { bytes in
            crc32(0, bytes.bindMemory(to: UInt8.self).baseAddress! + offset + 4, UInt32(size + 4))
        }
        guard crc == word(end - 4) else { throw Failure.invalid }
        let type = String(decoding: input[(offset + 4)..<(offset + 8)], as: UTF8.self)
        switch type {
        case "IHDR" where offset == 8, "PLTE", "tRNS", "IDAT", "IEND":
            png.append(input[offset..<end])
            if type == "IDAT" { idat.append(input[(offset + 8)..<(end - 4)]) }
        case "acTL", "fcTL", "fdAT": throw Failure.invalid
        default:
            guard input[offset + 4] & 32 != 0 else { throw Failure.invalid } // Unknown critical chunk
        }
        offset = end
        if type == "IEND" {
            guard size == 0, end == input.count else { throw Failure.invalid }
            ended = true
            break
        }
    }
    guard ended else { throw Failure.invalid }
    try checkRaster(idat, input, w, h)
    guard let source = CGImageSourceCreateWithData(png as CFData, nil),
          CGImageSourceGetCount(source) == 1,
          let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
          image.width == w, image.height == h else { throw Failure.invalid }
    return image
}

private func recognize(_ image: CGImage) throws -> Frame {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = CommandLine.arguments.last == "--english" ? ["en-US"] : ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image, orientation: .up).perform([request])
    let w = image.width, h = image.height
    let lines = (request.results ?? []).compactMap { observation -> Line? in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        // Vision uses a normalized, lower-left origin. Cover all touched pixels.
        let box = VNImageRectForNormalizedRect(observation.boundingBox, w, h)
        let x = max(0, Int(floor(box.minX))), y = max(0, h - Int(ceil(box.maxY)))
        let right = min(w, Int(ceil(box.maxX))), bottom = min(h, h - Int(floor(box.minY)))
        guard right > x, bottom > y else { return nil }
        return Line(text: candidate.string, confidence: min(1, max(0, candidate.confidence)),
                    x: x, y: y, width: right - x, height: bottom - y)
    }
    return Frame(width: w, height: h, lines: lines)
}

// In worker mode each message starts with two big-endian UInt32s: a
// request id echoed by the reply, then the number of payload bytes.
// A partial frame or a failed scan ends this session; never resync by
// searching the raw image for what might look like the next header.
private func readBytes(_ size: Int, allowEOF: Bool = false) throws -> Data? {
    var input = Data()
    while input.count < size {
        let n = min(65536, size - input.count)
        guard let part = try FileHandle.standardInput.read(upToCount: n), !part.isEmpty else {
            if allowEOF && input.isEmpty { return nil }
            throw Failure.invalid
        }
        input.append(part)
    }
    return input
}

private func encoded(_ data: Data) throws -> Data {
    let frame = try recognize(readPNG(data))
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return try encoder.encode(frame)
}

do {
    if CommandLine.arguments.count == 1 {
        var input = Data()
        while let part = try FileHandle.standardInput.read(upToCount: min(65536, maxBytes + 1 - input.count)),
              !part.isEmpty {
            input.append(part)
            guard input.count <= maxBytes else { throw Failure.tooLarge }
        }
        FileHandle.standardOutput.write(try encoded(input))
    } else if [["--worker"], ["--worker", "--english"]].contains(Array(CommandLine.arguments.dropFirst())) {
        while let header = try readBytes(8, allowEOF: true) {
            try autoreleasepool {
                let size = header[4..<8].reduce(0) { ($0 << 8) | Int($1) }
                guard size <= maxBytes else { throw Failure.tooLarge }
                guard size >= 33, let bytes = try readBytes(size) else { throw Failure.invalid }
                let output = try encoded(bytes)
                guard output.count <= 1024 * 1024 else { throw Failure.failed }
                var result = Data(header.prefix(4))
                withUnsafeBytes(of: UInt32(output.count).bigEndian) { result.append(contentsOf: $0) }
                result.append(output)
                try FileHandle.standardOutput.write(contentsOf: result)
            }
        }
    } else { throw Failure.invalid }
} catch {
    let code = (error as? Failure) ?? .failed
    FileHandle.standardError.write(Data((code.rawValue + "\n").utf8))
    exit(1)
}
