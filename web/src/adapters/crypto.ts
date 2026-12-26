// Client-side end-to-end encryption using Web Crypto API (AES-GCM-256).
// Payloads are encrypted at the platform edge BEFORE leaving the browser.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const keyCache = new Map<string, CryptoKey>();

export async function deriveSpaceKey(spaceId: string, passphrase?: string): Promise<CryptoKey> {
  const normalizedPass = passphrase ?? '';
  const cacheKey = `${spaceId}::${normalizedPass}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;

  // Canonical key derivation matching Apple CryptoBox.swift: "bloodnote:<spaceId>:<passphrase>"
  const secret = `bloodnote:${spaceId}:${normalizedPass}`;
  const rawMaterial = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  const key = await crypto.subtle.importKey(
    'raw',
    rawMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  keyCache.set(cacheKey, key);
  return key;
}

export async function encryptPayload(
  plaintextJson: string,
  spaceId: string,
  passphrase?: string
): Promise<{ ciphertext: string; nonce: string }> {
  const key = await deriveSpaceKey(spaceId, passphrase);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plaintextJson)
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(ct)),
    nonce: bytesToBase64(iv),
  };
}

export async function decryptPayload(
  ciphertextB64: string,
  nonceB64: string,
  spaceId: string,
  passphrase?: string
): Promise<string> {
  const key = await deriveSpaceKey(spaceId, passphrase);
  const iv = base64ToBytes(nonceB64);
  const ct = base64ToBytes(ciphertextB64);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return decoder.decode(pt);
}
