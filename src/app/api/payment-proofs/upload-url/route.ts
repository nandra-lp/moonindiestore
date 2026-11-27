import { NextRequest, NextResponse } from "next/server";

import {
  verifyPaymentProofToken,
  getOrderAndUser,
  validateOrderOwnership,
  validateOrderPayable,
  validateUploadBody,
  createSignedUploadUrl,
} from "@/lib/server/payment-proof-validation";

const NO_STORE = { "Cache-Control": "no-store" };

function jsonError(code: string, error: string, status: number) {
  return NextResponse.json({ code, error }, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  try {
    const decodedToken = await verifyPaymentProofToken(
      request.headers.get("authorization")
    );

    const body = await request.json().catch(() => null);
    const validation = validateUploadBody(body);
    if (!validation.ok) {
      return jsonError(
        validation.code ?? "request-failed",
        validation.error ?? "Permintaan tidak valid.",
        validation.status ?? 400
      );
    }

    const { orderId } = validation;
    if (!orderId) {
      return jsonError("invalid-file", "ID pesanan tidak valid.", 400);
    }

    const { order, user } = await getOrderAndUser(orderId, decodedToken.uid);

    const ownership = validateOrderOwnership(
      order,
      user,
      decodedToken.uid,
      decodedToken.email_verified === true
    );
    if (!ownership.ok) {
      return jsonError(
        ownership.code ?? "forbidden",
        ownership.error ?? "Akses ditolak.",
        ownership.status ?? 403
      );
    }

    const payable = validateOrderPayable(order!);
    if (!payable.ok) {
      return jsonError(
        payable.code ?? "order-not-payable",
        payable.error ?? "Pesanan tidak dapat menerima bukti pembayaran.",
        payable.status ?? 409
      );
    }

    const { path, signedUrl } = await createSignedUploadUrl(
      orderId,
      decodedToken.uid
    );

    return NextResponse.json(
      { path, signedUrl },
      { status: 200, headers: NO_STORE }
    );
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
    console.error("Payment-proof upload URL error:", err.message);
    return jsonError(
      "server-error",
      "Layanan unggah belum dikonfigurasi dengan benar.",
      500
    );
  }
}
