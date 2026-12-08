import { NextRequest, NextResponse } from "next/server";

import {
  verifyPaymentProofToken,
  getOrderAndUser,
  validateGetAccess,
  createSignedDownloadUrl,
  deletePaymentProof,
  finalizePaymentProof,
  isPaymentProofPath,
  isLegacyFirebaseStorageUrl,
  PAYMENT_PROOF_URL_MARKER,
} from "@/lib/server/payment-proof-validation";

const NO_STORE = { "Cache-Control": "no-store" };

function jsonError(code: string, error: string, status: number) {
  return NextResponse.json({ code, error }, { status, headers: NO_STORE });
}

type RouteContext = { params: Promise<{ orderId: string }> };

async function requireAuth(request: NextRequest) {
  const decodedToken = await verifyPaymentProofToken(
    request.headers.get("authorization")
  );
  return decodedToken;
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const decodedToken = await requireAuth(request);
    const { orderId } = await params;
    if (!orderId) {
      return jsonError("not-found", "Order tidak ditemukan.", 404);
    }

    const { order, user } = await getOrderAndUser(orderId, decodedToken.uid);

    const isAdmin = user?.role === "admin";
    const isOwner = user?.role === "owner";

    const access = validateGetAccess(
      order,
      user,
      decodedToken.uid,
      decodedToken.email_verified === true,
      isAdmin,
      isOwner
    );
    if (!access.ok) {
      return jsonError(
        access.code ?? "forbidden",
        access.error ?? "Akses ditolak.",
        access.status ?? 403
      );
    }

    // Jika URL bukti adalah publik (Firebase Storage lama), kembalikan langsung.
    const proofUrl = order?.bukti_pembayaran_url;
    if (
      typeof proofUrl === "string" &&
      proofUrl !== PAYMENT_PROOF_URL_MARKER
    ) {
      if (!isLegacyFirebaseStorageUrl(proofUrl)) {
        return jsonError(
          "proof-metadata-invalid",
          "Tautan bukti pembayaran tidak valid.",
          409
        );
      }
      return NextResponse.json(
        { url: proofUrl },
        { status: 200, headers: NO_STORE }
      );
    }

    if (!order || proofUrl !== PAYMENT_PROOF_URL_MARKER) {
      return jsonError(
        "proof-not-found",
        "Bukti pembayaran tidak ditemukan.",
        404
      );
    }

    const proofUid = order.uid_pelanggan;
    if (
      !proofUid ||
      !order.bukti_pembayaran_path ||
      !isPaymentProofPath(
        orderId,
        proofUid,
        order.bukti_pembayaran_path
      )
    ) {
      return jsonError(
        "proof-metadata-invalid",
        "Metadata bukti pembayaran tidak konsisten.",
        409
      );
    }

    const signedUrl = await createSignedDownloadUrl(
      order.bukti_pembayaran_path
    );

    return NextResponse.json({ url: signedUrl }, { status: 200, headers: NO_STORE });
  } catch (cause) {
    const err = cause as Error & { code?: string };
    if (err.code === "unauthorized") {
      return jsonError("unauthorized", err.message, 401);
    }
    if (err.code === "auth-service-unavailable") {
      return jsonError(
        "auth-service-unavailable",
        "Layanan autentikasi server belum tersedia.",
        503
      );
    }
    console.error("Payment-proof get URL error:", err.message);
    return jsonError("server-error", "Tidak dapat membuka bukti pembayaran.", 500);
  }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const decodedToken = await requireAuth(request);
    const { orderId } = await params;
    if (!orderId) {
      return jsonError("invalid-order", "ID pesanan tidak valid.", 400);
    }

    const body: unknown = await request.json().catch(() => null);
    if (
      typeof body !== "object" ||
      body === null ||
      !("path" in body) ||
      typeof body.path !== "string" ||
      !("fileName" in body) ||
      typeof body.fileName !== "string"
    ) {
      return jsonError(
        "invalid-proof-metadata",
        "Metadata bukti pembayaran tidak valid.",
        400
      );
    }

    const result = await finalizePaymentProof(
      orderId,
      decodedToken.uid,
      decodedToken.email_verified === true,
      body.path,
      body.fileName
    );
    if (!result.ok) {
      return jsonError(
        result.code ?? "request-failed",
        result.error ?? "Bukti pembayaran tidak dapat disimpan.",
        result.status ?? 400
      );
    }

    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
  } catch (cause) {
    const err = cause as Error & { code?: string };
    if (err.code === "unauthorized") {
      return jsonError("unauthorized", err.message, 401);
    }
    if (err.code === "auth-service-unavailable") {
      return jsonError(
        "auth-service-unavailable",
        "Layanan autentikasi server belum tersedia.",
        503
      );
    }
    console.error("Payment-proof finalize error:", err.message);
    return jsonError(
      "server-error",
      "Tidak dapat menyimpan status bukti pembayaran.",
      500
    );
  }
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const decodedToken = await requireAuth(request);
    const { orderId } = await params;
    if (!orderId) {
      return jsonError("not-found", "Order tidak ditemukan.", 404);
    }

    const result = await deletePaymentProof(
      orderId,
      decodedToken.uid,
      decodedToken.email_verified === true
    );
    if (!result.ok) {
      return jsonError(
        result.code ?? "forbidden",
        result.error ?? "Akses ditolak.",
        result.status ?? 403
      );
    }

    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
  } catch (cause) {
    const err = cause as Error & { code?: string };
    if (err.code === "unauthorized") {
      return jsonError("unauthorized", err.message, 401);
    }
    if (err.code === "auth-service-unavailable") {
      return jsonError(
        "auth-service-unavailable",
        "Layanan autentikasi server belum tersedia.",
        503
      );
    }
    console.error("Payment-proof delete error:", err.message);
    return jsonError("server-error", "Tidak dapat menghapus bukti pembayaran.", 500);
  }
}
