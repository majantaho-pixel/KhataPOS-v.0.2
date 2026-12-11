import { registerPlugin } from '@capacitor/core';
import type { SecuritySettings, TabId } from '../types.ts';

interface BiometricLockPluginInterface {
  isAvailable(): Promise<{ available: boolean; strongKeystore?: boolean; code?: number }>;
  authenticate(options: {
    title?: string;
    subtitle?: string;
    negativeText?: string;
  }): Promise<{ authenticated: boolean; keystoreBacked?: boolean }>;
}

const BiometricLock = registerPlugin<BiometricLockPluginInterface>('BiometricLock');

const PBKDF2_ITERATIONS = 100_000;
const MAX_FAILED_ATTEMPTS = 5;

let activeBiometricPrompts = 0;

export function isBiometricPromptActive(): boolean {
  return activeBiometricPrompts > 0;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function getCryptoRandomBytes(byteLength: number): Uint8Array {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Cryptographic random generator is unavailable in this environment.');
  }
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytes;
}

// Standards-compliant pure-JS SHA-256 + HMAC-SHA256 + PBKDF2-HMAC-SHA256
// used ONLY when WebCrypto crypto.subtle is unavailable (never falls back to weak hashes).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(val: number, bits: number): number {
  return (val >>> bits) | (val << (32 - bits));
}

function sha256(msg: Uint8Array): Uint8Array {
  const bitLen = msg.length * 8;
  const padLen = ((56 - ((msg.length + 1) % 64)) + 64) % 64;
  const padded = new Uint8Array(msg.length + 1 + padLen + 8);
  padded.set(msg, 0);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockKey = new Uint8Array(64);
  if (key.length > 64) {
    blockKey.set(sha256(key), 0);
  } else {
    blockKey.set(key, 0);
  }

  const oKey = new Uint8Array(64 + 32);
  const iKey = new Uint8Array(64 + data.length);
  for (let i = 0; i < 64; i += 1) {
    oKey[i] = blockKey[i] ^ 0x5c;
    iKey[i] = blockKey[i] ^ 0x36;
  }
  iKey.set(data, 64);
  const inner = sha256(iKey);
  oKey.set(inner, 64);
  return sha256(oKey);
}

function pbkdf2Sha256PureJs(
  passwordBytes: Uint8Array,
  saltBytes: Uint8Array,
  iterations: number
): Uint8Array {
  const blockInput = new Uint8Array(saltBytes.length + 4);
  blockInput.set(saltBytes, 0);
  blockInput[saltBytes.length + 3] = 1;

  let u = hmacSha256(passwordBytes, blockInput);
  const dk = new Uint8Array(u);
  for (let i = 1; i < iterations; i += 1) {
    u = hmacSha256(passwordBytes, u);
    for (let j = 0; j < 32; j += 1) {
      dk[j] ^= u[j];
    }
  }
  return dk;
}

async function derivePbkdf2Sha256(
  normalizedSecret: string,
  saltBytes: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const secretBytes = enc.encode(normalizedSecret);

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      secretBytes,
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes.buffer as ArrayBuffer,
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return new Uint8Array(bits);
  }

  return pbkdf2Sha256PureJs(secretBytes, saltBytes, iterations);
}

// Legacy migration verifier ONLY (no longer used for generating new hashes)
function verifyLegacyMigratedHash(secret: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'jsiter') return false;
  const saltHex = parts[2];
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const input = `${saltHex}:${secret}:khatapos-sec-v1`;
  for (let round = 0; round < 4096; round += 1) {
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ (ch + round), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (ch * 31 + round), 0x85ebca6b) >>> 0;
    }
  }
  const recomputed = `jsiter$4096$${saltHex}$${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  const enc = new TextEncoder();
  return constantTimeEqual(enc.encode(recomputed), enc.encode(storedHash));
}

export async function hashSecretValue(secret: string): Promise<string> {
  const normalized = secret.trim();
  const saltBytes = getCryptoRandomBytes(16);
  const derived = await derivePbkdf2Sha256(normalized, saltBytes, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(saltBytes)}$${toHex(derived)}`;
}

export async function verifySecretHashWithMigration(
  secret: string,
  storedHash?: string | null
): Promise<{ valid: boolean; migratedHash?: string }> {
  if (!storedHash || !secret) return { valid: false };
  const normalized = secret.trim();
  const parts = storedHash.split('$');
  if (parts.length !== 4) return { valid: false };

  const [scheme, iterStr, saltHex, expectedHex] = parts;

  if (scheme === 'pbkdf2') {
    try {
      const iterations = parseInt(iterStr, 10) || PBKDF2_ITERATIONS;
      if (iterations < 10_000) return { valid: false };
      const saltBytes = fromHex(saltHex);
      const actualBytes = await derivePbkdf2Sha256(normalized, saltBytes, iterations);
      const expectedBytes = fromHex(expectedHex);
      const valid = constantTimeEqual(actualBytes, expectedBytes);
      return { valid };
    } catch {
      return { valid: false };
    }
  }

  // Seamless one-time migration for any pre-hardening local hashes without locking users out
  if (scheme === 'jsiter') {
    const valid = verifyLegacyMigratedHash(normalized, storedHash);
    if (!valid) return { valid: false };
    const migratedHash = await hashSecretValue(normalized);
    return { valid: true, migratedHash };
  }

  return { valid: false };
}

export async function verifySecretHash(
  secret: string,
  storedHash?: string | null
): Promise<boolean> {
  const res = await verifySecretHashWithMigration(secret, storedHash);
  return res.valid;
}

export function generateRecoveryKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = getCryptoRandomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += alphabet[bytes[i] % alphabet.length];
  }
  return `KP-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function isValidPinFormat(pin: string): boolean {
  return /^\d{4,6}$/.test(pin.trim());
}

export function getLockoutRemainingSeconds(security?: SecuritySettings): number {
  if (!security?.lockoutUntil) return 0;
  const diff = Math.ceil((security.lockoutUntil - Date.now()) / 1000);
  return diff > 0 ? diff : 0;
}

export function computeNextFailedSecurityState(security: SecuritySettings): SecuritySettings {
  const attempts = (security.failedAttempts || 0) + 1;
  let lockoutUntil = security.lockoutUntil || 0;
  if (attempts >= MAX_FAILED_ATTEMPTS) {
    const multiplier = Math.min(8, Math.pow(2, attempts - MAX_FAILED_ATTEMPTS));
    lockoutUntil = Date.now() + 30_000 * multiplier;
  }
  return {
    ...security,
    failedAttempts: attempts,
    lockoutUntil,
  };
}

export function clearFailedSecurityState(security: SecuritySettings): SecuritySettings {
  return {
    ...security,
    failedAttempts: 0,
    lockoutUntil: 0,
  };
}

export function isSecurityConfigured(security?: SecuritySettings): boolean {
  if (!security) return false;
  return Boolean(security.pinHash || security.biometricEnabled);
}

export function isProtectedTab(tab: TabId): boolean {
  return tab === 'stock' || tab === 'settings';
}

export function resolveProtectedTabAccess(params: {
  targetTab: TabId;
  security?: SecuritySettings;
  sessionUnlocked: boolean;
  appLocked?: boolean;
}): {
  allowed: boolean;
  requiresAuth: boolean;
  securityConfigured: boolean;
  reason: 'public_tab' | 'app_locked' | 'security_unconfigured' | 'session_unlocked' | 'auth_required';
} {
  const securityConfigured = isSecurityConfigured(params.security);
  if (!isProtectedTab(params.targetTab)) {
    if (params.appLocked && securityConfigured) {
      return {
        allowed: false,
        requiresAuth: true,
        securityConfigured: true,
        reason: 'app_locked',
      };
    }
    return {
      allowed: true,
      requiresAuth: false,
      securityConfigured,
      reason: 'public_tab',
    };
  }

  if (params.appLocked && securityConfigured) {
    return {
      allowed: false,
      requiresAuth: true,
      securityConfigured: true,
      reason: 'app_locked',
    };
  }

  if (!securityConfigured) {
    return {
      allowed: true,
      requiresAuth: false,
      securityConfigured: false,
      reason: 'security_unconfigured',
    };
  }

  if (params.sessionUnlocked) {
    return {
      allowed: true,
      requiresAuth: false,
      securityConfigured: true,
      reason: 'session_unlocked',
    };
  }

  return {
    allowed: false,
    requiresAuth: true,
    securityConfigured: true,
    reason: 'auth_required',
  };
}

export type ProtectedTxAction = 'edit-tx' | 'delete-tx';

export interface VerifiedTxActionProof {
  nonce: string;
  action: ProtectedTxAction;
  customerId: string;
  entryId: string;
  issuedAt: number;
}

export function isTxActionProofValid(params: {
  proof: VerifiedTxActionProof | null | undefined;
  action: ProtectedTxAction;
  customerId: string;
  entryId: string;
  security?: SecuritySettings;
  appLocked?: boolean;
  nowMs?: number;
  maxAgeMs?: number;
}): boolean {
  const {
    proof,
    action,
    customerId,
    entryId,
    security,
    appLocked = false,
    nowMs = Date.now(),
    maxAgeMs = 15 * 60 * 1000,
  } = params;

  if (!proof || appLocked) return false;
  if (!isSecurityConfigured(security)) return false;
  if (proof.action !== action) return false;
  if (proof.customerId !== customerId || proof.entryId !== entryId) return false;
  if (!Number.isFinite(proof.issuedAt) || nowMs - proof.issuedAt < 0 || nowMs - proof.issuedAt > maxAgeMs) {
    return false;
  }
  return Boolean(proof.nonce && proof.nonce.trim().length > 0);
}

export async function checkBiometricAvailability(): Promise<{
  available: boolean;
  strongKeystore?: boolean;
  mode: 'android' | 'webauthn' | 'none';
}> {
  const isNative = Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.()
  );

  if (isNative) {
    try {
      const res = await BiometricLock.isAvailable();
      return {
        available: Boolean(res?.available),
        strongKeystore: Boolean(res?.strongKeystore),
        mode: res?.available ? 'android' : 'none',
      };
    } catch {
      return { available: false, mode: 'none' };
    }
  }

  if (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
  ) {
    try {
      const avail = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      return { available: avail, mode: avail ? 'webauthn' : 'none' };
    } catch {
      return { available: false, mode: 'none' };
    }
  }

  return { available: false, mode: 'none' };
}

export async function registerWebBiometricCredential(): Promise<string | null> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.credentials ||
    typeof window.PublicKeyCredential === 'undefined'
  ) {
    return null;
  }
  try {
    const challenge = getCryptoRandomBytes(32);
    const userId = getCryptoRandomBytes(16);

    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge: challenge.buffer as ArrayBuffer,
        rp: { name: 'KhataPOS' },
        user: {
          id: userId.buffer as ArrayBuffer,
          name: 'owner@khatapos.local',
          displayName: 'KhataPOS Store Owner',
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
        },
        timeout: 60000,
      },
    })) as PublicKeyCredential | null;

    if (!cred) return null;
    return toHex(new Uint8Array(cred.rawId));
  } catch {
    return null;
  }
}

export async function authenticateWithBiometrics(
  reason: string,
  webCredentialIdHex?: string | null
): Promise<boolean> {
  const isNative = Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.()
  );

  if (isNative) {
    activeBiometricPrompts += 1;
    try {
      const res = await BiometricLock.authenticate({
        title: 'KhataPOS Security',
        subtitle: reason,
        negativeText: 'Use PIN',
      });
      return Boolean(res?.authenticated);
    } catch {
      return false;
    } finally {
      activeBiometricPrompts = Math.max(0, activeBiometricPrompts - 1);
    }
  }

  if (
    webCredentialIdHex &&
    typeof navigator !== 'undefined' &&
    navigator.credentials &&
    typeof window.PublicKeyCredential !== 'undefined'
  ) {
    activeBiometricPrompts += 1;
    try {
      const challenge = getCryptoRandomBytes(32);
      const rawIdBytes = fromHex(webCredentialIdHex);
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: challenge.buffer as ArrayBuffer,
          allowCredentials: [
            {
              type: 'public-key',
              id: rawIdBytes.buffer as ArrayBuffer,
            },
          ],
          userVerification: 'required',
          timeout: 60000,
        },
      });
      return Boolean(assertion);
    } catch {
      return false;
    } finally {
      activeBiometricPrompts = Math.max(0, activeBiometricPrompts - 1);
    }
  }

  return false;
}
