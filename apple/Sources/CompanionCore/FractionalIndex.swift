import Foundation

/// Base-62 lexicographic fractional indexing helper matching `habits_sync.md` Section 2.
/// Enables single-row drag-and-drop reordering (`"a0"`, `"a0V"`, `"a1"`) without rewriting lists.
public enum FractionalIndex {
    private static let digits: [UInt8] = Array("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz".utf8)
    private static let base = digits.count // 62

    /// Returns a string strictly between `a` and `b` in ASCII lexicographic order.
    /// - If both are `nil`/empty, returns `"a0"`.
    /// - If only `b` is provided, returns a key strictly before `b`.
    /// - If only `a` is provided, returns a key strictly after `a`.
    public static func between(_ a: String?, _ b: String?) -> String {
        let lower = a ?? ""
        let upper = b ?? ""

        if lower.isEmpty && upper.isEmpty {
            return "a0"
        }

        let loBytes = Array(lower.utf8)
        let hiBytes = Array(upper.utf8)

        if !upper.isEmpty && !lower.isEmpty && lower >= upper {
            // Invalid ordering passed: step deterministically past `lower`.
            return appendMid(lower)
        }

        if upper.isEmpty {
            return incrementKey(loBytes)
        }

        var result: [UInt8] = []
        var i = 0
        while true {
            let loDigit = i < loBytes.count ? digitIndex(loBytes[i]) : 0
            let hiDigit = i < hiBytes.count ? digitIndex(hiBytes[i]) : base

            if loDigit == hiDigit {
                result.append(digits[loDigit])
                i += 1
                continue
            }

            if hiDigit - loDigit > 1 {
                let mid = (loDigit + hiDigit) / 2
                result.append(digits[mid])
                let candidate = String(decoding: result, as: UTF8.self)
                if lower.isEmpty || candidate > lower {
                    return candidate
                }
                result.removeLast()
                result.append(digits[loDigit])
                i += 1
                continue
            }

            // Adjacent digits (hiDigit - loDigit == 1): emit lower digit and continue below `base`.
            result.append(digits[loDigit])
            // If lower has no more bytes, midpoint of [0, base) is 'V' (index 31).
            if i + 1 >= loBytes.count {
                result.append(digits[base / 2])
                return String(decoding: result, as: UTF8.self)
            }
            i += 1
        }
    }

    /// Generates `count` evenly ordered keys starting from `"a0"`.
    public static func sequence(count: Int) -> [String] {
        guard count > 0 else { return [] }
        var keys: [String] = []
        keys.reserveCapacity(count)
        var prev: String?
        for _ in 0..<count {
            let next = between(prev, nil)
            keys.append(next)
            prev = next
        }
        return keys
    }

    private static func incrementKey(_ bytes: [UInt8]) -> String {
        var copy = bytes
        // Keep the canonical prefix form ("a0", "a1", ...) when possible.
        if let last = copy.last {
            let idx = digitIndex(last)
            if idx + 1 < base {
                copy[copy.count - 1] = digits[idx + 1]
                return String(decoding: copy, as: UTF8.self)
            }
        }
        copy.append(digits[base / 2])
        return String(decoding: copy, as: UTF8.self)
    }

    private static func appendMid(_ key: String) -> String {
        var bytes = Array(key.utf8)
        bytes.append(digits[base / 2])
        return String(decoding: bytes, as: UTF8.self)
    }

    private static func digitIndex(_ byte: UInt8) -> Int {
        if let idx = digits.firstIndex(of: byte) {
            return idx
        }
        return 0
    }
}
