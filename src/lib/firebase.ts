import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut,
  type ConfirmationResult,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromServer,
  getFirestore,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { KiranaAppState } from '../types.ts';

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionCheckStarted = false;

export async function testFirestoreConnection(): Promise<void> {
  if (connectionCheckStarted || typeof window === 'undefined') return;
  connectionCheckStarted = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function createPhoneRecaptcha(containerId: string): RecaptchaVerifier {
  return new RecaptchaVerifier(auth, containerId, { size: 'invisible' });
}

export async function startFirebasePhoneOtp(
  phoneE164: string,
  verifier: RecaptchaVerifier
): Promise<ConfirmationResult> {
  return signInWithPhoneNumber(auth, phoneE164, verifier);
}

export async function signInWithFirebaseGoogle(): Promise<User> {
  const res = await signInWithPopup(auth, googleAuthProvider);
  return res.user;
}

export async function signOutFirebaseUser(): Promise<void> {
  await signOut(auth);
}

/**
 * Mirrors compact store summary + records to Firestore when the owner is signed into Firebase Auth.
 * Large receipt/manual Udhar image blobs stay in the dedicated attachment storage endpoint
 * so Firestore document limits (1MB) are never exceeded.
 */
export async function mirrorStoreSummaryToFirestore(
  state: KiranaAppState
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !state.storeId) return false;
  if (!user.emailVerified && !user.phoneNumber) return false;
  const storeId = state.storeId;
  const now = new Date().toISOString();
  const uid = user.uid;

  try {
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'users', uid),
      {
        uid,
        displayName: (user.displayName || state.account?.ownerName || '').slice(0, 120),
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
    batch.set(
      doc(db, 'users', uid, 'private', 'profile'),
      {
        uid,
        phone: (user.phoneNumber || state.account?.phone || '').slice(0, 32),
        email: (user.email || '').slice(0, 160),
        storeId: storeId.slice(0, 128),
        updatedAt: now,
      },
      { merge: true }
    );
    batch.set(
      doc(db, 'stores', storeId),
      {
        storeId: storeId.slice(0, 128),
        ownerUid: uid,
        shopName: (state.shopName || '').slice(0, 160),
        sharingPreference: state.sharingPreference === 'sms' ? 'sms' : 'whatsapp',
        lastSync: state.lastSync || now,
      },
      { merge: true }
    );

    for (const p of state.products.slice(0, 150)) {
      batch.set(doc(collection(db, 'stores', storeId, 'products'), p.id), {
        id: p.id,
        ownerUid: uid,
        name: p.name.slice(0, 160),
        type: p.type,
        price: p.price,
        costPrice: p.costPrice,
        stock: p.stock,
        lowLimit: p.lowLimit,
      });
    }

    for (const c of state.customers.slice(0, 150)) {
      batch.set(doc(collection(db, 'stores', storeId, 'customers'), c.id), {
        id: c.id,
        ownerUid: uid,
        name: c.name.slice(0, 160),
        phone: (c.phone || '').slice(0, 32),
        portalCode: (c.portalCode || '').slice(0, 32),
        balance: c.balance,
        entryCount: Array.isArray(c.ledger) ? c.ledger.length : 0,
        updatedAt: now,
      });
    }

    for (const b of state.bills.slice(0, 150)) {
      batch.set(doc(collection(db, 'stores', storeId, 'bills'), b.id), {
        id: b.id.slice(0, 64),
        ownerUid: uid,
        date: b.date,
        paymentMode: b.paymentMode,
        customerName: (b.customerName || 'Walk-in').slice(0, 160),
        total: b.total,
        paidAmount: typeof b.paidAmount === 'number' ? b.paidAmount : b.total,
      });
    }

    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `stores/${storeId}`);
  }
}
