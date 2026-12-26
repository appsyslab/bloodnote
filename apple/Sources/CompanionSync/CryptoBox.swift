import Foundation
import CryptoKit

public enum CryptoBoxError: Error, LocalizedError, Sendable {
    case invalidBase64
    case invalidNonce
    case invalidCombinedCiphertext
    case encryptionFailed
    case decryptionFailed

    public var errorDescription: String? {
        switch self {
        case .invalidBase64: return "Invalid base64 encoding"
        case .invalidNonce: return "Invalid AES-GCM nonce"
        case .invalidCombinedCiphertext: return "Invalid ciphertext payload"
        case .encryptionFailed: return "Encryption failed"
        case .decryptionFailed: return "Decryption failed (check space passphrase)"
        }
    }
}

public struct EncryptedPayload: Codable, Sendable, Equatable {
    public var ciphertext: String
    public var nonce: String
    public var version: Int

    public init(ciphertext: String, nonce: String, version: Int = 1) {
        self.ciphertext = ciphertext
        self.nonce = nonce
        self.version = version
    }
}

/// Edge-side end-to-end encryption using Apple `CryptoKit` (`AES.GCM` 256-bit).
/// Payloads are encrypted BEFORE leaving the device so the sync relay never sees plaintext.
public struct CryptoBox: Sendable {
    private let keyData: Data

    public init(key: SymmetricKey) {
        self.keyData = key.withUnsafeBytes { Data($0) }
    }

    /// Derives a deterministic 256-bit key from a user passphrase and space ID using SHA-256.
    /// (Matches lightweight local-first multi-device sharing with Web Crypto.)
    public init(passphrase: String, spaceId: String) {
        let material = "bloodnote:\(spaceId):\(passphrase)"
        let digest = SHA256.hash(data: Data(material.utf8))
        self.keyData = Data(digest)
    }

    public static func generateRandomKey() -> SymmetricKey {
        SymmetricKey(size: .bits256)
    }

    public func encrypt(_ plaintext: Data) throws -> EncryptedPayload {
        let key = SymmetricKey(data: keyData)
        let nonce = AES.GCM.Nonce()
        let sealed = try AES.GCM.seal(plaintext, using: key, nonce: nonce)
        var combined = Data()
        combined.append(sealed.ciphertext)
        combined.append(sealed.tag)

        return EncryptedPayload(
            ciphertext: combined.base64EncodedString(),
            nonce: Data(nonce).base64EncodedString(),
            version: 1
        )
    }

    public func decrypt(_ payload: EncryptedPayload) throws -> Data {
        guard let combined = Data(base64Encoded: payload.ciphertext) else {
            throw CryptoBoxError.invalidBase64
        }
        guard let nonceData = Data(base64Encoded: payload.nonce),
              let nonce = try? AES.GCM.Nonce(data: nonceData) else {
            throw CryptoBoxError.invalidNonce
        }
        guard combined.count >= 16 else {
            throw CryptoBoxError.invalidCombinedCiphertext
        }

        let ciphertext = combined.dropLast(16)
        let tag = combined.suffix(16)
        let sealedBox = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
        let key = SymmetricKey(data: keyData)
        do {
            return try AES.GCM.open(sealedBox, using: key)
        } catch {
            throw CryptoBoxError.decryptionFailed
        }
    }

    public func encryptJSON<T: Encodable>(_ value: T) throws -> EncryptedPayload {
        let data = try JSONEncoder().encode(value)
        return try encrypt(data)
    }

    public func decryptJSON<T: Decodable>(_ type: T.Type, from payload: EncryptedPayload) throws -> T {
        let data = try decrypt(payload)
        return try JSONDecoder().decode(type, from: data)
    }
}
