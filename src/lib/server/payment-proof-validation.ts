import "server-only";

import { randomUUID } from "node:crypto";
import type { DecodedIdToken } from "firebase-admin/auth";
import {
  FieldValue,
  Timestamp,
  type DocumentData,
  type DocumentSnapshot,
} from "firebase-admin/firestore";

import { db as adminDb, verifyIdToken } from "./firebase-admin";
import { getSupabaseAdmin } from "./supabase-admin";
import type { Order, UserDoc } from "@/types/firestore";
import { COLLECTIONS } from "@/lib/firebase/collections";

const PAYMENT_PROOFS_BUCKET = "payment-proofs";
const PAYMENT_PROOF_URL_MARKER = "supabase:private";
const MAX_PAYMENT_PROOF_BYTES = 5 * 1024 * 1024;
const PAYMENT_PROOF_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const INVALID_TOKEN_CODES = new Set([
  "auth/argument-error",
  "auth/id-token-expired",
  "auth/id-token-revoked",
  "auth/invalid-id-token",
  "auth/tenant-id-mismatch",
  "auth/user-disabled",
  "auth/user-not-found",
]);

export type PaymentProofOrder = Order & { id: string };
export type PaymentProofUser = UserDoc & { id: string };
type OperationResult = {
  ok: boolean;
  status?: number;
  code?: string;
  error?: string;
  proofUid?: string;
};

export function getPaymentProofPath(orderId: string, uid: string) {
  return `bukti-pembayaran/${orderId}/${uid}`;
}

export function isPaymentProofPath(
  orderId: string,
  uid: string,
  path: string
) {
  const prefix = getPaymentProofPath(orderId, uid);
  if (path === prefix) return true;
  const uploadId = path.startsWith(`${prefix}/`)
    ? path.slice(prefix.length + 1)
    : "";
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    uploadId
  );
}

function isNewPaymentProofUploadPath(
  orderId: string,
  uid: string,
  path: string
) {
  const prefix = `${getPaymentProofPath(orderId, uid)}/`;
  return (
    path.startsWith(prefix) &&
    isPaymentProofPath(orderId, uid, path) &&
    path !== getPaymentProofPath(orderId, uid)
  );
}

function getErrorCode(cause: unknown) {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
  ) {
    return cause.code;
  }
  return null;
}

function codedError(message: string, code: string) {
  return Object.assign(new Error(message), { code });
}

function sanitizePaymentProofFileName(value: string) {
  const fileName = value
    .split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim();

  return fileName && fileName.length <= 255 ? fileName : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isLegacyFirebaseStorageUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
    if (!bucket) return false;
    return url.hostname === "firebasestorage.googleapis.com"
      ? url.pathname.startsWith(`/v0/b/${bucket}/o/`)
      : url.hostname === "storage.googleapis.com" &&
          url.pathname.startsWith(`/${bucket}/`);
  } catch {
    return false;
  }
}

function getFirestoreDocData<T extends DocumentData>(snap: DocumentSnapshot<DocumentData>): T | null {
  if (!snap.exists) return null;
  const data = snap.data() as T | undefined;
  return data ?? null;
}

async function requireAdminDb() {
  if (!adminDb) throw new Error("Firebase Admin Firestore not initialized.");
  return adminDb;
}

export async function getOrderAndUser(
  orderId: string,
  uid: string
): Promise<{ order: PaymentProofOrder | null; user: PaymentProofUser | null }> {
  const db = await requireAdminDb();
  const [orderSnap, userSnap] = await Promise.all([
    db.collection(COLLECTIONS.orders).doc(orderId).get(),
    db.collection(COLLECTIONS.users).doc(uid).get(),
  ]);

  const order = getFirestoreDocData<Order>(orderSnap);
  const user = getFirestoreDocData<UserDoc>(userSnap);

  return {
    order: order ? ({ ...order, id: orderSnap.id } as PaymentProofOrder) : null,
    user: user ? ({ ...user, id: userSnap.id } as PaymentProofUser) : null,
  };
}

export async function verifyPaymentProofToken(
  authorizationHeader: string | null
): Promise<DecodedIdToken> {
  if (!authorizationHeader?.startsWith("Bearer ")) {
    throw codedError("Sesi login tidak valid.", "unauthorized");
  }

  const token = authorizationHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw codedError("Sesi login tidak valid.", "unauthorized");
  }

  try {
    return await verifyIdToken(token);
  } catch (cause) {
    const code = getErrorCode(cause);
    if (code && INVALID_TOKEN_CODES.has(code)) {
      throw codedError("Sesi login tidak valid.", "unauthorized");
    }
    throw codedError(
      "Layanan autentikasi server belum tersedia.",
      "auth-service-unavailable"
    );
  }
}

export function validateOrderOwnership(
  order: PaymentProofOrder | null,
  user: PaymentProofUser | null,
  uid: string,
  emailVerified: boolean
): { ok: boolean; status?: number; code?: string; error?: string } {
  if (!order || !user) {
    return { ok: false, status: 404, code: "order-not-found", error: "Pesanan atau pengguna tidak ditemukan." };
  }

  if (
    user.role !== "customer" ||
    (user.requires_email_verification === true && !emailVerified) ||
    order.uid_pelanggan !== uid
  ) {
    return { ok: false, status: 403, code: "forbidden", error: "Anda tidak dapat mengakses bukti pembayaran untuk pesanan ini." };
  }

  return { ok: true };
}

export function validateOrderPayable(
  order: PaymentProofOrder
): { ok: boolean; status?: number; code?: string; error?: string } {
  if (
    order.order_siap === false ||
    order.status_order !== "diproses" ||
    !["bca", "qris"].includes(String(order.metode_pembayaran)) ||
    !["menunggu", "bukti_dikirim"].includes(String(order.status_pembayaran ?? "menunggu"))
  ) {
    return { ok: false, status: 409, code: "order-not-payable", error: "Pesanan belum dapat menerima bukti pembayaran." };
  }

  return { ok: true };
}

export function validateUploadBody(body: unknown): {
  ok: boolean;
  orderId?: string;
  contentType?: string;
  size?: number;
  status?: number;
  code?: string;
  error?: string;
} {
  if (!isRecord(body)) {
    return { ok: false, status: 400, code: "invalid-request", error: "Permintaan unggah tidak valid." };
  }

  const { orderId, contentType, size } = body;

  if (
    typeof orderId !== "string" ||
    !ORDER_ID_PATTERN.test(orderId) ||
    typeof contentType !== "string" ||
    !PAYMENT_PROOF_CONTENT_TYPES.includes(contentType) ||
    typeof size !== "number" ||
    !Number.isInteger(size) ||
    size <= 0 ||
    size > MAX_PAYMENT_PROOF_BYTES
  ) {
    return { ok: false, status: 400, code: "invalid-file", error: "Format atau ukuran file bukti tidak valid." };
  }

  return { ok: true, orderId, contentType, size };
}

export async function createSignedUploadUrl(orderId: string, uid: string): Promise<{
  path: string;
  signedUrl: string;
}> {
  const path = `${getPaymentProofPath(orderId, uid)}/${randomUUID()}`;
  const { data, error } = await getSupabaseAdmin().storage
    .from(PAYMENT_PROOFS_BUCKET)
    .createSignedUploadUrl(path);

  if (error) {
    throw error;
  }

  if (!data?.signedUrl) {
    throw new Error("Gagal membuat signed URL unggahan.");
  }

  return { path, signedUrl: data.signedUrl };
}

export async function finalizePaymentProof(
  orderId: string,
  uid: string,
  emailVerified: boolean,
  uploadPath: string,
  uploadedFileName: string
): Promise<OperationResult> {
  if (!ORDER_ID_PATTERN.test(orderId)) {
    return {
      ok: false,
      status: 400,
      code: "invalid-order",
      error: "ID pesanan tidak valid.",
    };
  }
  if (!isNewPaymentProofUploadPath(orderId, uid, uploadPath)) {
    return {
      ok: false,
      status: 400,
      code: "invalid-proof-path",
      error: "Path bukti pembayaran tidak valid.",
    };
  }
  const fileName = sanitizePaymentProofFileName(uploadedFileName);
  if (!fileName) {
    return {
      ok: false,
      status: 400,
      code: "invalid-proof-name",
      error: "Nama file bukti pembayaran tidak valid.",
    };
  }

  const { order, user } = await getOrderAndUser(orderId, uid);
  const ownership = validateOrderOwnership(order, user, uid, emailVerified);
  if (!ownership.ok) return ownership;

  const payable = validateOrderPayable(order!);
  if (!payable.ok) return payable;

  const prefix = getPaymentProofPath(orderId, uid);
  const uploadId = uploadPath.slice(prefix.length + 1);
  const { data: files, error } = await getSupabaseAdmin().storage
    .from(PAYMENT_PROOFS_BUCKET)
    .list(prefix, { limit: 10, search: uploadId });
  if (error) throw error;

  const file = files?.find((entry) => entry.name === uploadId);
  if (!file) {
    return {
      ok: false,
      status: 409,
      code: "proof-not-uploaded",
      error: "File bukti pembayaran belum berhasil diunggah.",
    };
  }

  const metadata: unknown = file.metadata;
  if (
    !isRecord(metadata) ||
    typeof metadata.mimetype !== "string" ||
    !PAYMENT_PROOF_CONTENT_TYPES.includes(metadata.mimetype) ||
    typeof metadata.size !== "number" ||
    !Number.isInteger(metadata.size) ||
    metadata.size <= 0 ||
    metadata.size > MAX_PAYMENT_PROOF_BYTES
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid-stored-file",
      error: "Format atau ukuran file bukti tidak valid.",
    };
  }
  const uploadedAt = file?.created_at ? new Date(file.created_at) : null;
  if (!uploadedAt || Number.isNaN(uploadedAt.getTime())) {
    return {
      ok: false,
      status: 409,
      code: "invalid-stored-file",
      error: "Waktu unggah file tidak dapat diverifikasi.",
    };
  }

  const db = await requireAdminDb();
  const orderRef = db.collection(COLLECTIONS.orders).doc(orderId);
  const userRef = db.collection(COLLECTIONS.users).doc(uid);

  const result = await db.runTransaction<OperationResult>(async (transaction) => {
    const [orderSnap, userSnap] = await Promise.all([
      transaction.get(orderRef),
      transaction.get(userRef),
    ]);
    const orderData = getFirestoreDocData<Order>(orderSnap);
    const userData = getFirestoreDocData<UserDoc>(userSnap);
    const order = orderData
      ? ({ ...orderData, id: orderSnap.id } as PaymentProofOrder)
      : null;
    const user = userData
      ? ({ ...userData, id: userSnap.id } as PaymentProofUser)
      : null;

    const ownership = validateOrderOwnership(order, user, uid, emailVerified);
    if (!ownership.ok) return ownership;

    const payable = validateOrderPayable(order!);
    if (!payable.ok) return payable;

    transaction.update(orderRef, {
      status_pembayaran: "bukti_dikirim",
      bukti_pembayaran_url: PAYMENT_PROOF_URL_MARKER,
      bukti_pembayaran_path: uploadPath,
      bukti_pembayaran_nama_file: fileName,
      bukti_pembayaran_mime_type: metadata.mimetype,
      bukti_pembayaran_ukuran_byte: metadata.size,
      bukti_pembayaran_waktu_upload: Timestamp.fromDate(uploadedAt),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true };
  });

  if (!result.ok) return result;
  await removeStalePaymentProofFiles(orderId, uid, uploadPath);
  return { ok: true };
}

export async function createSignedDownloadUrl(path: string): Promise<string> {
  const { data, error } = await getSupabaseAdmin().storage
    .from(PAYMENT_PROOFS_BUCKET)
    .createSignedUrl(path, 60);

  if (error) {
    throw error;
  }

  if (!data?.signedUrl) {
    throw new Error("Gagal membuat signed URL unduhan.");
  }

  return data.signedUrl;
}

export async function removePaymentProofFile(orderId: string, uid: string): Promise<void> {
  await removeStalePaymentProofFiles(orderId, uid);
}

async function removeStalePaymentProofFiles(
  orderId: string,
  uid: string,
  keepPath?: string
) {
  const storage = getSupabaseAdmin().storage.from(PAYMENT_PROOFS_BUCKET);
  const prefix = getPaymentProofPath(orderId, uid);
  if (keepPath !== prefix) {
    const { error } = await storage.remove([prefix]);
    if (error) throw error;
  }

  const paths: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await storage.list(prefix, {
      limit: 100,
      offset,
    });
    if (error) throw error;

    const files = (data ?? []).filter(
      (entry) => isRecord(entry.metadata) && entry.name
    );
    paths.push(
      ...files
        .map((entry) => `${prefix}/${entry.name}`)
        .filter((path) => path !== keepPath)
    );
    if ((data?.length ?? 0) < 100) break;
  }

  for (let index = 0; index < paths.length; index += 100) {
    const { error } = await storage.remove(paths.slice(index, index + 100));
    if (error) throw error;
  }
}

export async function deletePaymentProof(
  orderId: string,
  uid: string,
  emailVerified: boolean
): Promise<OperationResult> {
  const db = await requireAdminDb();
  const orderRef = db.collection(COLLECTIONS.orders).doc(orderId);
  const userRef = db.collection(COLLECTIONS.users).doc(uid);

  const result = await db.runTransaction<OperationResult>(async (transaction) => {
    const [orderSnap, userSnap] = await Promise.all([
      transaction.get(orderRef),
      transaction.get(userRef),
    ]);
    const orderData = getFirestoreDocData<Order>(orderSnap);
    const userData = getFirestoreDocData<UserDoc>(userSnap);
    const order = orderData
      ? ({ ...orderData, id: orderSnap.id } as PaymentProofOrder)
      : null;
    const user = userData
      ? ({ ...userData, id: userSnap.id } as PaymentProofUser)
      : null;
    const isAdmin = user?.role === "admin";
    const isOwner = user?.role === "owner";

    const access = validateDeleteAccess(
      order,
      user,
      uid,
      emailVerified,
      isAdmin,
      isOwner
    );
    if (!access.ok) return access;
    if (!order) {
      return {
        ok: false,
        status: 404,
        code: "proof-not-found",
        error: "Bukti pembayaran tidak ditemukan.",
      };
    }

    const proofUid =
      typeof order.uid_pelanggan === "string" ? order.uid_pelanggan : uid;
    if (
      order.bukti_pembayaran_url === PAYMENT_PROOF_URL_MARKER &&
      (!order.bukti_pembayaran_path ||
        !isPaymentProofPath(
          orderId,
          proofUid,
          order.bukti_pembayaran_path
        ))
    ) {
      return {
        ok: false,
        status: 409,
        code: "proof-metadata-invalid",
        error: "Metadata bukti pembayaran tidak konsisten.",
      };
    }

    if (
      order.bukti_pembayaran_url !== PAYMENT_PROOF_URL_MARKER &&
      (order.bukti_pembayaran_url != null ||
        order.bukti_pembayaran_path != null)
    ) {
      return {
        ok: false,
        status: 404,
        code: "proof-not-found",
        error: "Bukti pembayaran Supabase tidak ditemukan.",
      };
    }

    transaction.update(orderRef, {
      status_pembayaran:
        order.status_pembayaran === "terverifikasi"
          ? "terverifikasi"
          : "menunggu",
      bukti_pembayaran_url: FieldValue.delete(),
      bukti_pembayaran_path: FieldValue.delete(),
      bukti_pembayaran_nama_file: FieldValue.delete(),
      bukti_pembayaran_mime_type: FieldValue.delete(),
      bukti_pembayaran_ukuran_byte: FieldValue.delete(),
      bukti_pembayaran_waktu_upload: FieldValue.delete(),
      ...(order.status_pembayaran === "terverifikasi"
        ? {}
        : { waktu_pembayaran: FieldValue.delete() }),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true, proofUid };
  });

  if (!result.ok) return result;
  await removePaymentProofFile(orderId, result.proofUid ?? uid);
  return { ok: true };
}

export function validateDeleteAccess(
  order: PaymentProofOrder | null,
  user: PaymentProofUser | null,
  uid: string,
  emailVerified: boolean,
  isAdmin: boolean,
  isOwner: boolean
): { ok: boolean; status?: number; code?: string; error?: string } {
  if (!order || !user) {
    return { ok: false, status: 404, code: "proof-not-found", error: "Bukti pembayaran tidak ditemukan." };
  }

  if (isAdmin || isOwner) {
    return { ok: true };
  }

  const isCustomerDeletingOwnUnverifiedProof =
    user.role === "customer" &&
    (user.requires_email_verification !== true || emailVerified) &&
    order.uid_pelanggan === uid &&
    ["menunggu", "diproses"].includes(order.status_order) &&
    order.status_pembayaran !== "terverifikasi" &&
    (order.bukti_pembayaran_url === PAYMENT_PROOF_URL_MARKER ||
      (order.bukti_pembayaran_url == null &&
        order.bukti_pembayaran_path == null));

  if (!isCustomerDeletingOwnUnverifiedProof) {
    return { ok: false, status: 403, code: "forbidden", error: "Anda tidak dapat menghapus bukti pembayaran ini." };
  }

  return { ok: true };
}

export function validateGetAccess(
  order: PaymentProofOrder | null,
  user: PaymentProofUser | null,
  uid: string,
  emailVerified: boolean,
  isAdmin: boolean,
  isOwner: boolean
): { ok: boolean; status?: number; code?: string; error?: string } {
  if (!order || !user) {
    return { ok: false, status: 404, code: "proof-not-found", error: "Pesanan atau pengguna tidak ditemukan." };
  }

  const isCustomerOwner =
    user.role === "customer" &&
    (user.requires_email_verification !== true || emailVerified) &&
    order.uid_pelanggan === uid;

  if (!isCustomerOwner && !isAdmin && !isOwner) {
    return { ok: false, status: 403, code: "forbidden", error: "Anda tidak dapat melihat bukti pembayaran ini." };
  }

  return { ok: true };
}

export { PAYMENT_PROOF_URL_MARKER, PAYMENT_PROOFS_BUCKET };
