import Foundation
import CompanionCore

// MARK: - Wire Envelopes (matching CONTRACT.md /sync-server)

public struct SyncDeltaPushRequest: Codable, Sendable {
    public var deviceId: String
    public var hlc: String
    public var ciphertext: String
    public var nonce: String
    public var version: Int

    enum CodingKeys: String, CodingKey {
        case deviceId = "device_id"
        case hlc, ciphertext, nonce, version
    }

    public init(deviceId: String, hlc: String, ciphertext: String, nonce: String, version: Int = 1) {
        self.deviceId = deviceId
        self.hlc = hlc
        self.ciphertext = ciphertext
        self.nonce = nonce
        self.version = version
    }
}

public struct SyncDeltaPushResponse: Codable, Sendable {
    public var ok: Bool
    public var seq: Int64
    public var spaceId: String
    public var receivedAt: String

    enum CodingKeys: String, CodingKey {
        case ok, seq
        case spaceId = "space_id"
        case receivedAt = "received_at"
    }
}

public struct SyncDeltaRecord: Codable, Sendable {
    public var seq: Int64
    public var deviceId: String
    public var hlc: String
    public var ciphertext: String
    public var nonce: String
    public var version: Int
    public var receivedAt: String?

    enum CodingKeys: String, CodingKey {
        case seq
        case deviceId = "device_id"
        case hlc, ciphertext, nonce, version
        case receivedAt = "received_at"
    }
}

public struct SyncDeltaPullResponse: Codable, Sendable {
    public var ok: Bool
    public var spaceId: String
    public var latestSeq: Int64
    public var deltas: [SyncDeltaRecord]

    enum CodingKeys: String, CodingKey {
        case ok
        case spaceId = "space_id"
        case latestSeq = "latest_seq"
        case deltas
    }
}

public enum SyncClientError: Error, LocalizedError, Sendable {
    case invalidURL(String)
    case httpError(Int, String)
    case invalidResponse

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let url): return "Invalid sync URL: \(url)"
        case .httpError(let code, let body): return "HTTP \(code): \(body)"
        case .invalidResponse: return "Invalid server response"
        }
    }
}

// MARK: - URLSession + SSE Sync Client

public final class SyncClient: SyncPort, Sendable {
    public let baseURL: URL
    public let spaceId: String
    public let crypto: CryptoBox
    private let session: URLSession

    public init(
        baseURL: URL = URL(string: "http://127.0.0.1:8787")!,
        spaceId: String,
        crypto: CryptoBox,
        session: URLSession = .shared
    ) {
        self.baseURL = baseURL
        self.spaceId = spaceId
        self.crypto = crypto
        self.session = session
    }

    public func healthCheck() async throws -> Bool {
        let url = baseURL.appendingPathComponent("health")
        let (_, response) = try await session.data(from: url)
        guard let http = response as? HTTPURLResponse else { return false }
        return http.statusCode == 200
    }

    public func push(delta: DeltaEnvelope, deviceId: String) async throws -> Int64 {
        let encrypted = try crypto.encryptJSON(delta)
        let body = SyncDeltaPushRequest(
            deviceId: deviceId,
            hlc: delta.hlc,
            ciphertext: encrypted.ciphertext,
            nonce: encrypted.nonce,
            version: encrypted.version
        )

        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("spaces")
            .appendingPathComponent(spaceId)
            .appendingPathComponent("deltas")

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)

        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw SyncClientError.invalidResponse
        }
        guard (200...299).contains(http.statusCode) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw SyncClientError.httpError(http.statusCode, text)
        }
        let decoded = try JSONDecoder().decode(SyncDeltaPushResponse.self, from: data)
        return decoded.seq
    }

    public func pull(since seq: Int64) async throws -> (latestSeq: Int64, deltas: [DeltaEnvelope]) {
        guard var components = URLComponents(
            url: baseURL
                .appendingPathComponent("v1")
                .appendingPathComponent("spaces")
                .appendingPathComponent(spaceId)
                .appendingPathComponent("deltas"),
            resolvingAgainstBaseURL: false
        ) else {
            throw SyncClientError.invalidURL(baseURL.absoluteString)
        }
        components.queryItems = [URLQueryItem(name: "since", value: String(seq))]
        guard let url = components.url else {
            throw SyncClientError.invalidURL(baseURL.absoluteString)
        }

        let (data, response) = try await session.data(from: url)
        guard let http = response as? HTTPURLResponse else {
            throw SyncClientError.invalidResponse
        }
        guard (200...299).contains(http.statusCode) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw SyncClientError.httpError(http.statusCode, text)
        }

        let decoded = try JSONDecoder().decode(SyncDeltaPullResponse.self, from: data)
        var envelopes: [DeltaEnvelope] = []
        for rec in decoded.deltas {
            let encrypted = EncryptedPayload(ciphertext: rec.ciphertext, nonce: rec.nonce, version: rec.version)
            if let envelope = try? crypto.decryptJSON(DeltaEnvelope.self, from: encrypted) {
                envelopes.append(envelope)
            }
        }
        return (decoded.latestSeq, envelopes)
    }

    /// Subscribes to Server-Sent Events at `/v1/spaces/:spaceId/events?since=<seq>`.
    public func streamEvents(since seq: Int64) -> AsyncThrowingStream<(seq: Int64, delta: DeltaEnvelope), Error> {
        let baseURL = self.baseURL
        let spaceId = self.spaceId
        let crypto = self.crypto
        let session = self.session

        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    guard var components = URLComponents(
                        url: baseURL
                            .appendingPathComponent("v1")
                            .appendingPathComponent("spaces")
                            .appendingPathComponent(spaceId)
                            .appendingPathComponent("events"),
                        resolvingAgainstBaseURL: false
                    ) else {
                        throw SyncClientError.invalidURL(baseURL.absoluteString)
                    }
                    components.queryItems = [URLQueryItem(name: "since", value: String(seq))]
                    guard let url = components.url else {
                        throw SyncClientError.invalidURL(baseURL.absoluteString)
                    }

                    var req = URLRequest(url: url)
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    req.timeoutInterval = 3600

                    let (bytes, response) = try await session.bytes(for: req)
                    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                        throw SyncClientError.invalidResponse
                    }

                    var currentId: Int64 = seq
                    var currentData = ""
                    var lineBuffer: [UInt8] = []

                    func handleLine(_ line: String) {
                        if line.hasPrefix(":") {
                            return // keepalive comment
                        } else if line.hasPrefix("id:") {
                            let val = line.dropFirst(3).trimmingCharacters(in: .whitespaces)
                            currentId = Int64(val) ?? currentId
                        } else if line.hasPrefix("data:") {
                            let val = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                            if !currentData.isEmpty { currentData.append("\n") }
                            currentData.append(val)
                        } else if line.isEmpty && !currentData.isEmpty {
                            let data = Data(currentData.utf8)
                            currentData = ""
                            if let record = try? JSONDecoder().decode(SyncDeltaRecord.self, from: data) {
                                let enc = EncryptedPayload(
                                    ciphertext: record.ciphertext,
                                    nonce: record.nonce,
                                    version: record.version
                                )
                                if let delta = try? crypto.decryptJSON(DeltaEnvelope.self, from: enc) {
                                    continuation.yield((record.seq, delta))
                                }
                            }
                        }
                    }

                    // Parse raw bytes instead of `bytes.lines`, because Swift's AsyncLineSequence
                    // skips empty lines and would never emit the blank-line SSE frame boundary.
                    for try await byte in bytes {
                        if Task.isCancelled { break }
                        if byte == 0x0A { // '\n'
                            if lineBuffer.last == 0x0D { // strip trailing '\r'
                                lineBuffer.removeLast()
                            }
                            let line = String(decoding: lineBuffer, as: UTF8.self)
                            lineBuffer.removeAll(keepingCapacity: true)
                            handleLine(line)
                        } else {
                            lineBuffer.append(byte)
                        }
                    }
                    if !lineBuffer.isEmpty {
                        if lineBuffer.last == 0x0D { lineBuffer.removeLast() }
                        handleLine(String(decoding: lineBuffer, as: UTF8.self))
                        handleLine("") // flush trailing frame
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }

            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }
}
