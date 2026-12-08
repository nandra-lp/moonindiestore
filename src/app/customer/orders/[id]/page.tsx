"use client";

import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useParams, useRouter } from "next/navigation";
import Image from "next/image";
import qrisImage from "@/images/mis-qris.jpeg";
import { RequireRole } from "@/components/AuthGuard";
import { DashboardShell } from "@/components/dashboard/Shell";
import { useAuth } from "@/context/AuthContext";
import {
  deleteDocById,
  getEstimasi,
  getOrder,
  listDetailByOrder,
  listProduksiByOrder,
  listTrackingByOrder,
  type WithDocId,
} from "@/lib/db";
import { COLLECTIONS } from "@/lib/firebase/collections";
import {
  MAX_BUKTI_PEMBAYARAN_BYTES,
  deletePaymentProofForOrder,
  finalizePaymentProof,
  uploadBuktiPembayaran,
  validasiBuktiPembayaran,
} from "@/lib/payment-proof-client";
import { hapusFileStorage } from "@/lib/storage";
import { PaymentProofLink } from "@/components/payment/PaymentProofLink";
import { formatRupiah, formatTanggal, hitungProgresProduksi, LABEL_TAHAP, TAHAP_PRODUKSI } from "@/lib/estimasi";
import type {
  DetailOrder,
  Order,
  PerkiraanHarga,
  Produksi,
  TrackingOrder,
} from "@/types/firestore";
import { BackLink, Badge, DangerButton, orderTone } from "@/components/ui";
import { DesainCustomView } from "@/components/ui";
import { useProdukMap } from "@/hooks/useLookup";
import { Check, AlertCircle, Clock, Package, FileText, Circle, CheckCircle, MinusCircle, CreditCard, Upload } from "lucide-react";

function DetailInner() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const router = useRouter();
  const { profile, firebaseUser } = useAuth();
  const [order, setOrder] = useState<WithDocId<Order> | null>(null);
  const [detail, setDetail] = useState<WithDocId<DetailOrder>[]>([]);
  const [produksi, setProduksi] = useState<WithDocId<Produksi>[]>([]);
  const [tracking, setTracking] = useState<WithDocId<TrackingOrder>[]>([]);
  const [estimasi, setEstimasi] = useState<WithDocId<PerkiraanHarga> | null>(null);
  const [denied, setDenied] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [deletingProof, setDeletingProof] = useState(false);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  const [proofSuccess, setProofSuccess] = useState<string | null>(null);
  const [proofStage, setProofStage] = useState<"preparing" | "uploading" | "saving" | null>(null);
  const [proofProgress, setProofProgress] = useState(0);
  const [uploadedProof, setUploadedProof] = useState<{
    file: File;
    proof: { url: string; path: string };
  } | null>(null);
  const namaProduk = useProdukMap();

  useEffect(() => {
    if (!id) return;
    (async () => {
      const o = await getOrder(id);
      if (!o) return;
      if (profile?.id_pelanggan && o.id_pelanggan !== profile.id_pelanggan) {
        setDenied(true);
        return;
      }
      setOrder(o);
      const [d, p, t] = await Promise.all([
        listDetailByOrder(id),
        listProduksiByOrder(id),
        listTrackingByOrder(id),
      ]);
      setDetail(d);
      setProduksi(p);
      setTracking(t);
      if (o.id_estimasi) {
        getEstimasi(o.id_estimasi)
          .then((e) => {
            if (e && e.id_pelanggan === o.id_pelanggan) setEstimasi(e);
          })
          .catch(() => {});
      }
    })().catch(() => {});
  }, [id, profile?.id_pelanggan]);

  async function batalkan() {
    if (!order || order.status_order !== "menunggu" || cancelling) return;
    if (!confirm("Batalkan pesanan ini? Item, tracking, dan file desainnya ikut dihapus.")) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await Promise.allSettled([
        ...tracking.map((t) => deleteDocById(COLLECTIONS.tracking_order, t.id)),
        ...detail.map(async (d) => {
          await hapusFileStorage(d.desain_path).catch(() => {});
          await deleteDocById(COLLECTIONS.detail_order, d.id);
        }),
      ]);
      await deletePaymentProofForOrder(
        order.id,
        order.bukti_pembayaran_url,
        order.bukti_pembayaran_path,
        firebaseUser
      );
      await deleteDocById(COLLECTIONS.orders, order.id);
      router.push("/customer/orders");
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : "Gagal membatalkan pesanan.");
    } finally {
      setCancelling(false);
    }
  }

  async function kirimBuktiPembayaran(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!order || !proofFile || !firebaseUser || uploadingProof) return;

    const validationError = validasiBuktiPembayaran(proofFile);
    if (validationError) {
      setProofError(validationError);
      return;
    }

    setUploadingProof(true);
    setProofError(null);
    setProofSuccess(null);
    setProofProgress(0);
    const form = event.currentTarget;
    try {
      let proof =
        uploadedProof?.file === proofFile ? uploadedProof.proof : null;
      if (!proof) {
        setProofStage("preparing");
        proof = await uploadBuktiPembayaran(
          proofFile,
          order.id,
          firebaseUser,
          setProofProgress,
          (status) => setProofStage(status)
        );
        setUploadedProof({ file: proofFile, proof });
      }

      setProofStage("saving");
      await finalizePaymentProof(
        order.id,
        proof.path,
        proofFile.name,
        firebaseUser
      );
      setOrder({
        ...order,
        status_pembayaran: "bukti_dikirim",
        bukti_pembayaran_url: proof.url,
        bukti_pembayaran_path: proof.path,
      });
      setProofFile(null);
      setUploadedProof(null);
      form.reset();
      setProofSuccess("Bukti pembayaran berhasil dikirim dan sedang menunggu pemeriksaan admin.");
    } catch (err) {
      const code =
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        typeof err.code === "string"
          ? err.code
          : "";
      if (code === "forbidden") {
        setProofError(
          "Akses ditolak. Pastikan akun Anda terverifikasi dan pesanan ini masih dapat menerima bukti pembayaran."
        );
      } else if (code === "order-not-payable") {
        setProofError("Pesanan sudah tidak dapat menerima bukti pembayaran. Muat ulang halaman untuk melihat status terbaru.");
      } else if (
        code === "network-request-failed" ||
        code === "request-timeout" ||
        code === "upload-timeout"
      ) {
        setProofError(
          "Unggahan ke Supabase Storage gagal atau melewati batas waktu. Periksa koneksi, lalu kirim ulang bukti."
        );
      } else {
        setProofError(
          err instanceof Error ? err.message : "Gagal mengirim bukti pembayaran."
        );
      }
    } finally {
      setUploadingProof(false);
      setProofStage(null);
    }
  }

  async function hapusBuktiPembayaran() {
    if (
      !order ||
      !firebaseUser ||
      order.bukti_pembayaran_url !== "supabase:private" ||
      order.status_pembayaran === "terverifikasi" ||
      deletingProof
    ) {
      return;
    }
    if (!confirm("Hapus bukti pembayaran ini? Anda dapat mengunggah bukti pengganti setelahnya.")) return;

    setDeletingProof(true);
    setProofError(null);
    setProofSuccess(null);
    try {
      await deletePaymentProofForOrder(
        order.id,
        order.bukti_pembayaran_url,
        order.bukti_pembayaran_path,
        firebaseUser
      );
      setOrder({
        ...order,
        status_pembayaran: "menunggu",
        bukti_pembayaran_url: null,
        bukti_pembayaran_path: null,
      });
      setProofSuccess("Bukti pembayaran berhasil dihapus.");
      setUploadedProof(null);
    } catch (err) {
      setProofError(
        err instanceof Error ? err.message : "Gagal menghapus bukti pembayaran."
      );
    } finally {
      setDeletingProof(false);
    }
  }

  function pilihBuktiPembayaran(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0] ?? null;
    setProofSuccess(null);
    setProofError(null);

    if (!file) {
      setProofFile(null);
      setUploadedProof(null);
      setProofProgress(0);
      return;
    }

    const validationError = validasiBuktiPembayaran(file);
    if (validationError) {
      setProofFile(null);
      setUploadedProof(null);
      setProofError(validationError);
      event.currentTarget.value = "";
      return;
    }

    setProofFile(file);
    setUploadedProof(null);
    setProofProgress(0);
  }

  if (denied) {
    return (
      <DashboardShell role="customer" title="Detail Pesanan" contain="6xl">
        <div className="rounded-xl border border-magenta/30 bg-magenta/5 p-6">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 shrink-0 text-magenta mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-medium text-ink">Order ini bukan milik akunmu.</p>
              <p className="mt-1 text-sm text-zinc-600">Kamu tidak diizinkan mengakses detail pesanan ini.</p>
            </div>
          </div>
          <div className="mt-4">
            <BackLink href="/customer/orders">Kembali ke pesanan saya</BackLink>
          </div>
        </div>
      </DashboardShell>
    );
  }

  if (!order) {
    return (
      <DashboardShell role="customer" title="Detail Pesanan" contain="6xl">
        <div className="flex items-center justify-center py-12">
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-100 animate-pulse">
              <Circle className="h-5 w-5 text-zinc-400" aria-hidden="true" />
            </div>
            <p className="text-sm text-zinc-500">Memuat detail pesanan…</p>
          </div>
        </div>
      </DashboardShell>
    );
  }

  const progres = hitungProgresProduksi(produksi);
  let persen = progres.persen;
  const tahapTerakhir = progres.tahapTerakhir;
  const status = order.status_order;

  if (status === "selesai") persen = 100;

  const activeIdx = tahapTerakhir ? TAHAP_PRODUKSI.indexOf(tahapTerakhir as typeof TAHAP_PRODUKSI[number]) : -1;

  const statusPembayaran = order.status_pembayaran ?? "menunggu";
  let alurJudul = "";
  let alurDesc = "";
  let alurBerhasil = false;
  if (status === "dibatalkan") {
    alurJudul = "Pesanan dibatalkan";
    alurDesc = "Pesanan ini tidak akan diproses.";
  } else if (status === "selesai") {
    alurJudul = "Pesanan selesai";
    alurDesc = "Pesanan sudah selesai diproduksi dan dikirim.";
    alurBerhasil = true;
  } else if (statusPembayaran === "terverifikasi") {
    alurJudul = "Pembayaran terverifikasi";
    alurDesc =
      status === "produksi"
        ? "Pesanan sedang diproduksi."
        : "Pembayaran sudah valid. Pesanan akan segera diproses.";
    alurBerhasil = true;
  } else if (statusPembayaran === "bukti_dikirim") {
    alurJudul = "Bukti pembayaran sedang diperiksa";
    alurDesc = "Admin akan memverifikasi pembayaran sebelum pesanan diproses.";
  } else if (status === "diproses") {
    alurJudul = "Pesanan disetujui — silakan bayar";
    alurDesc = "Selesaikan pembayaran, lalu unggah bukti agar pesanan dapat diproses.";
  } else {
    alurJudul = "Menunggu konfirmasi admin";
    alurDesc = "Admin sedang meninjau pesanan dan mengonfirmasi total akhir.";
  }

  return (
    <DashboardShell role="customer" title="Detail Pesanan" contain="6xl" className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <BackLink href="/customer/orders">Semua pesanan</BackLink>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight text-ink">
            Order <code className="font-mono text-base bg-cream px-1.5 py-0.5 rounded">{order.id.slice(0, 8).toUpperCase()}</code>
          </h1>
          <Badge tone={orderTone(status)}>{status}</Badge>
          {status === "menunggu" && (
            <DangerButton disabled={cancelling} onClick={batalkan} className="ml-auto">
              {cancelling ? "Membatalkan…" : "Batalkan pesanan"}
            </DangerButton>
          )}
        </div>
      </div>

      {cancelError && (
        <div className="rounded-xl border border-magenta/30 bg-magenta/5 p-4" role="alert">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 shrink-0 text-magenta mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-medium text-ink">Gagal membatalkan</p>
              <p className="mt-1 text-sm text-zinc-600">{cancelError}</p>
            </div>
          </div>
        </div>
      )}

      {/* Order Meta */}
      <div className="rounded-xl border border-zinc-200 bg-cream/50 p-4 md:p-5">
        <dl className="grid gap-3 sm:grid-cols-2 md:grid-cols-4 text-sm">
          <div>
            <dt className="text-zinc-500">Dipesan pada</dt>
            <dd className="mt-0.5 font-medium text-ink">{formatTanggal(order.tgl_order)}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">Estimasi selesai</dt>
            <dd className="mt-0.5 font-medium text-ink">{order.estimasi_selesai ? formatTanggal(order.estimasi_selesai) : "—"}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">Pelanggan</dt>
            <dd className="mt-0.5 font-medium text-ink">{profile?.nama ?? "—"}</dd>
          </div>
          <div className="text-right sm:text-left">
            <dt className="text-zinc-500">Total</dt>
            <dd className="mt-0.5 text-xl font-bold text-cyan font-mono">{formatRupiah(order.total_harga)}</dd>
          </div>
        </dl>
      </div>

      <div
        className={`rounded-xl border p-4 ${
          alurBerhasil
            ? "border-green-600/30 bg-green-50"
            : statusPembayaran === "bukti_dikirim"
              ? "border-moon-blue/30 bg-moon-blue/5"
              : "border-moon-yellow/40 bg-moon-yellow/10"
        }`}
        role="status"
      >
        <p className="text-sm font-semibold text-moon-ink">{alurJudul}</p>
        <p className="mt-1 text-sm text-zinc-600">{alurDesc}</p>
      </div>

      {(order.metode_pembayaran === "bca" || order.metode_pembayaran === "qris") && (
        <section aria-labelledby="payment-heading" className="rounded-xl border border-zinc-200 bg-white p-5 md:p-6">
          <h2 id="payment-heading" className="flex items-center gap-2 text-lg font-semibold text-ink">
            <CreditCard className="h-5 w-5 text-zinc-400" aria-hidden="true" />
            Pembayaran {order.metode_pembayaran === "qris" ? "QRIS" : "BCA"}
          </h2>
          {order.status_pembayaran === "terverifikasi" ? (
            <p className="mt-3 rounded-lg bg-green-50 p-3 text-sm font-medium text-green-700">
              Pembayaran telah dikonfirmasi admin. Pesanan dapat dilanjutkan.
            </p>
          ) : order.status_order === "dibatalkan" ? (
            <p className="mt-3 rounded-lg bg-zinc-100 p-3 text-sm text-zinc-600">
              Pesanan dibatalkan. Jangan melakukan transfer untuk pesanan ini.
            </p>
          ) : order.status_order !== "diproses" ? (
            <p className="mt-3 text-sm text-zinc-600">
              Menunggu admin meninjau pesanan dan mengonfirmasi total akhir. Silakan transfer dan unggah bukti setelah status pesanan berubah menjadi <strong>diproses</strong>.
            </p>
          ) : (
            <>
              {order.metode_pembayaran === "qris" ? (
                <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row sm:items-center">
                  <div className="w-full max-w-[336px] rounded-xl bg-white p-3 ring-1 ring-zinc-200">
                    <Image
                      src={qrisImage}
                      alt="Kode QRIS Moon Indie Store untuk pembayaran"
                      width={648}
                      height={642}
                      unoptimized
                      className="block h-auto w-full object-contain"
                    />
                  </div>
                  <dl className="space-y-2">
                    <div>
                      <dt className="text-sm text-zinc-500">Total pembayaran</dt>
                      <dd className="font-mono text-lg font-semibold text-ink">{formatRupiah(order.total_harga)}</dd>
                    </div>
                    <div>
                      <dt className="text-sm text-zinc-500">Metode</dt>
                      <dd className="font-medium text-ink">QRIS</dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div>
                    <dt className="text-sm text-zinc-500">Bank</dt>
                    <dd className="font-medium text-ink">BCA</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-zinc-500">Nomor rekening</dt>
                    <dd className="font-mono font-semibold text-ink">4750477785</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-zinc-500">Atas nama</dt>
                    <dd className="font-medium text-ink">Rafsan Jani</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-zinc-500">Total</dt>
                    <dd className="font-mono font-semibold text-ink">{formatRupiah(order.total_harga)}</dd>
                  </div>
                </dl>
              )}
              <p className="mt-3 text-sm text-zinc-600">
                {order.metode_pembayaran === "qris"
                  ? "Bayar sesuai total yang sudah dikonfirmasi admin. Setelah itu, unggah bukti untuk diperiksa sebelum pesanan dilanjutkan."
                  : "Transfer sesuai total yang sudah dikonfirmasi admin. Setelah itu, unggah bukti untuk diperiksa sebelum pesanan dilanjutkan."}
              </p>
              <div className="mt-3 rounded-lg border border-moon-blue/20 bg-moon-blue/5 p-3">
                <p className="text-sm font-semibold text-ink">Cantumkan rincian pesanan pada catatan pembayaran</p>
                <p className="mt-1 text-sm leading-6 text-zinc-600">
                  Jika tersedia kolom catatan atau berita pembayaran, tuliskan{" "}
                  <strong>
                    Order {order.id.slice(0, 8).toUpperCase()} - {profile?.nama ?? "Nama Anda"}
                  </strong>
                  {" "}agar pembayaran mudah dicocokkan dengan pesanan. Jika tidak ada kolom catatan, pastikan bukti pembayaran yang diunggah menampilkan detail transaksi.
                </p>
              </div>

              {order.bukti_pembayaran_url && (
                <div className="mt-3 text-sm">
                  <PaymentProofLink
                    orderId={order.id}
                    className="font-medium text-cyan underline underline-offset-2"
                  >
                    Lihat bukti pembayaran yang dikirim
                  </PaymentProofLink>
                  {order.status_pembayaran === "bukti_dikirim" && (
                    <span className="ml-2 text-zinc-500">Menunggu pemeriksaan admin.</span>
                  )}
                  {order.bukti_pembayaran_url === "supabase:private" && (
                      <button
                        type="button"
                        onClick={hapusBuktiPembayaran}
                        disabled={deletingProof || uploadingProof}
                        className="ml-3 font-medium text-magenta underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {deletingProof ? "Menghapus…" : "Hapus bukti"}
                      </button>
                    )}
                </div>
              )}

              <form
                onSubmit={kirimBuktiPembayaran}
                className="mt-5 space-y-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 sm:p-5"
              >
                <div>
                  <h3 className="font-semibold text-ink">
                    {order.status_pembayaran === "bukti_dikirim" ? "Ganti bukti pembayaran" : "Unggah bukti pembayaran"}
                  </h3>
                  <p className="mt-1 text-sm leading-6 text-zinc-600">
                    Pilih tangkapan layar atau foto bukti transaksi yang menampilkan status berhasil, jumlah pembayaran, dan waktu transaksi.
                  </p>
                </div>
                <label className="block text-sm font-medium text-ink" htmlFor="payment-proof">
                  File bukti pembayaran
                </label>
                <input
                  id="payment-proof"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={pilihBuktiPembayaran}
                  className="block w-full rounded-lg border border-zinc-300 bg-white text-sm text-zinc-700 file:mr-4 file:border-0 file:bg-cream file:px-4 file:py-3 file:font-semibold file:text-ink hover:file:bg-gold/20 focus-visible:outline-2 focus-visible:outline-moon-blue focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={uploadingProof}
                  required
                />
                <p className="text-xs leading-5 text-zinc-500">
                  Format JPG, PNG, atau WebP. Ukuran maksimal{" "}
                  {(MAX_BUKTI_PEMBAYARAN_BYTES / 1024 / 1024).toFixed(0)} MB.
                </p>
                {proofFile && (
                  <p className="break-all rounded-lg bg-white px-3 py-2 text-sm text-zinc-700 ring-1 ring-zinc-200">
                    File dipilih: <span className="font-medium">{proofFile.name}</span>
                    <span className="ml-1 text-zinc-500">
                      ({(proofFile.size / 1024 / 1024).toFixed(2)} MB)
                    </span>
                  </p>
                )}
                {uploadingProof && (proofStage === "preparing" || proofStage === "uploading") && (
                  <div
                    className="space-y-2"
                    role="progressbar"
                    aria-label="Progres unggah bukti pembayaran"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={proofProgress}
                  >
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <span className="font-medium text-ink">
                        {proofStage === "preparing" ? "Menyediakan unggahan…" : "Mengunggah file"}
                      </span>
                      <span className="tabular-nums text-zinc-600">{proofProgress}%</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-zinc-200">
                      <div
                        className="h-full rounded-full bg-moon-blue transition-[width] duration-200"
                        style={{ width: `${proofProgress}%` }}
                      />
                    </div>
                  </div>
                )}
                {uploadingProof && proofStage === "saving" && (
                  <p className="text-sm font-medium text-moon-blue" role="status">
                    File berhasil diunggah. Menyimpan status pembayaran…
                  </p>
                )}
                {proofError && (
                  <p className="rounded-lg border border-magenta/20 bg-magenta/5 p-3 text-sm text-magenta" role="alert">
                    {proofError}
                  </p>
                )}
                {proofSuccess && (
                  <p className="rounded-lg border border-green-600/20 bg-green-50 p-3 text-sm text-green-700" role="status">
                    {proofSuccess}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={uploadingProof || !proofFile}
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-ink/90 focus-visible:outline-2 focus-visible:outline-moon-blue focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  {proofStage === "preparing"
                    ? "Menyediakan unggahan…"
                    : proofStage === "uploading"
                      ? "Mengunggah bukti…"
                      : proofStage === "saving"
                        ? "Menyimpan status…"
                        : order.status_pembayaran === "bukti_dikirim"
                          ? "Kirim bukti pengganti"
                          : "Kirim bukti pembayaran"}
                </button>
              </form>
            </>
          )}
        </section>
      )}

      {/* Main Grid: Progress + Cost */}
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        {/* Production Progress */}
        <section aria-labelledby="progress-heading" className="space-y-5">
          <header>
            <h2 id="progress-heading" className="text-lg font-semibold text-ink flex items-center gap-2">
              <Package className="h-5 w-5 text-zinc-400" aria-hidden="true" />
              Progres produksi
            </h2>
          </header>

          <div className="rounded-xl border border-zinc-200 bg-white p-5 md:p-6">
            {/* Progress Bar */}
            <div className="mb-6">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-medium text-ink">Kemajuan</span>
                <span className="text-2xl font-bold text-gold">{persen}%</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-ink/10">
                <div
                  className={`h-full rounded-full transition-all duration-700 ease-out ${
                    status === "dibatalkan" ? "bg-zinc-400" : "bg-gold"
                  }`}
                  style={{ width: `${persen}%` }}
                />
              </div>
            </div>

            {/* Production Stages */}
            <ol className="space-y-3" role="list" aria-label="Tahap produksi">
              {TAHAP_PRODUKSI.map((t, i) => {
                const rec = produksi.find((p) => p.tahap_produksi === t);
                const done = (i <= activeIdx && rec && rec.status_produksi === "selesai") || status === "selesai";
                const running = i === activeIdx && rec && rec.status_produksi === "berjalan" && status !== "dibatalkan";
                const isLast = i === TAHAP_PRODUKSI.length - 1;

                let statusText = "Belum dimulai";
                let statusIcon = <Circle className="h-4 w-4 text-zinc-300" aria-hidden="true" />;
                let iconClass = "text-zinc-300";

                if (done) {
                  statusText = rec ? `${rec.status_produksi} · ${rec.keterangan || "Selesai"}` : "Selesai";
                  statusIcon = <CheckCircle className="h-4 w-4 text-gold" aria-hidden="true" />;
                  iconClass = "text-gold";
                } else if (running) {
                  statusText = `${rec?.status_produksi || "Berjalan"} · ${rec?.keterangan || "Sedang diproses"}`;
                  statusIcon = <Circle className="h-4 w-4 text-gold animate-pulse" aria-hidden="true" />;
                  iconClass = "text-gold";
                } else if (rec) {
                  statusText = `${rec.status_produksi} · ${rec.keterangan || "-"}`;
                  statusIcon = <MinusCircle className="h-4 w-4 text-zinc-400" aria-hidden="true" />;
                  iconClass = "text-zinc-400";
                }

                return (
                  <li key={t} className="flex items-start gap-4 relative">
                    {/* Connector line */}
                    {!isLast && (
                      <div className="absolute left-5 top-10 h-full w-0.5 bg-zinc-200" aria-hidden="true" />
                    )}
                    <div className="relative flex shrink-0 items-center justify-center w-10 h-10 rounded-full bg-white border-2 transition-colors" style={{ borderColor: iconClass.replace("text-", "") }}>
                      {statusIcon}
                    </div>
                    <div className="min-w-0 flex-1 pt-1">
                      <p className="font-medium text-ink">{LABEL_TAHAP[t]}</p>
                      <p className="mt-0.5 text-sm text-zinc-500">{statusText}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        {/* Cost Summary */}
        <section aria-labelledby="cost-heading" className="space-y-5">
          <header>
            <h2 id="cost-heading" className="text-lg font-semibold text-ink flex items-center gap-2">
              <FileText className="h-5 w-5 text-zinc-400" aria-hidden="true" />
              Ringkasan biaya
            </h2>
          </header>

          <div className="rounded-xl border border-zinc-200 bg-white p-5 md:p-6">
            {estimasi ? (
              <>
                <div className="border-b border-zinc-100 pb-4 mb-4">
                  <p className="text-xs text-zinc-500 uppercase tracking-wider mb-2">Estimasi awal</p>
                  <dl className="space-y-3 text-sm">
                    <div className="flex justify-between gap-4">
                      <dt className="text-zinc-600 min-w-0 break-words">
                        {namaProduk?.[estimasi.id_produk] ?? `Produk #${estimasi.id_produk.slice(0, 8)}`} × {estimasi.jumlah}
                      </dt>
                      <dd className="font-medium text-ink whitespace-nowrap font-mono">{formatRupiah(estimasi.harga_satuan * estimasi.jumlah)}</dd>
                    </div>
                    <div className="flex justify-between gap-4 text-zinc-600">
                      <dt>Biaya bahan</dt>
                      <dd className="font-medium text-ink">{formatRupiah(estimasi.biaya_bahan)}</dd>
                    </div>
                    <div className="flex justify-between gap-4 text-zinc-600">
                      <dt>Biaya produksi</dt>
                      <dd className="font-medium text-ink">{formatRupiah(estimasi.biaya_produksi)}</dd>
                    </div>
                    <div className="flex justify-between gap-4 border-t border-zinc-200 pt-3">
                      <dt className="font-semibold text-ink">Total estimasi awal</dt>
                      <dd className="font-bold text-cyan font-mono">{formatRupiah(estimasi.total_estimasi)}</dd>
                    </div>
                  </dl>
                </div>

                <div className="border-b border-zinc-100 pb-4 mb-4">
                  <p className="text-xs text-zinc-500 uppercase tracking-wider mb-2">Total order aktual</p>
                  <div className="flex justify-between gap-4">
                    <dt className="font-semibold text-ink">Total order</dt>
                    <dd className="text-xl font-bold text-ink font-mono">{formatRupiah(order.total_harga)}</dd>
                  </div>
                </div>

                {(() => {
                  const selisih = order.total_harga - estimasi.total_estimasi;
                  if (selisih === 0) return (
                    <p className="text-sm text-zinc-500 text-center py-2">Total sama persis dengan estimasi awal.</p>
                  );
                  return (
                    <p className={`text-sm font-medium text-center py-2 ${selisih > 0 ? "text-magenta" : "text-green-600"}`}>
                      {selisih > 0 ? "Naik " : "Hemat "} {formatRupiah(Math.abs(selisih))} dari estimasi awal.
                    </p>
                  );
                })()}
              </>
            ) : (
              <>
                <dl className="space-y-3 text-sm">
                  {detail.length === 0 ? (
                    <div className="text-center py-6 text-zinc-500">Belum ada rincian biaya.</div>
                  ) : (
                    detail.map((d) => (
                      <div key={d.id} className="flex justify-between gap-4 py-2 border-b border-zinc-100 last:border-0">
                        <dt className="min-w-0 break-words text-zinc-600">
                          {namaProduk?.[d.id_produk] ?? `Produk #${d.id_produk.slice(0, 8)}`} × {d.jumlah}
                        </dt>
                        <dd className="font-medium text-ink whitespace-nowrap font-mono">{formatRupiah(d.subtotal)}</dd>
                      </div>
                    ))
                  )}
                </dl>
                <div className="mt-4 flex justify-between gap-4 border-t border-zinc-200 pt-3">
                  <dt className="font-semibold text-ink">Total order</dt>
                  <dd className="text-xl font-bold text-ink font-mono">{formatRupiah(order.total_harga)}</dd>
                </div>
                {!estimasi && detail.length > 0 && (
                  <p className="mt-2 text-sm text-zinc-500 text-center">Order dibuat langsung tanpa estimasi awal.</p>
                )}
              </>
            )}
            <p className="mt-4 text-xs text-zinc-500 text-center">
              Total final dikonfirmasi admin setelah cek desain & spesifikasi.
            </p>
          </div>
        </section>
      </div>

      {/* Tracking History */}
      <section aria-labelledby="tracking-heading" className="space-y-5">
        <header className="flex items-center justify-between">
          <h2 id="tracking-heading" className="text-lg font-semibold text-ink flex items-center gap-2">
            <Clock className="h-5 w-5 text-zinc-400" aria-hidden="true" />
            Riwayat tracking
          </h2>
          <Badge tone={orderTone(status)}>{status}</Badge>
        </header>

        <div className="rounded-xl border border-zinc-200 bg-white">
          {tracking.length === 0 ? (
            <div className="p-8 text-center">
              <Clock className="mx-auto mb-3 h-10 w-10 text-zinc-300" aria-hidden="true" />
              <p className="text-zinc-500">Belum ada update tracking.</p>
              <p className="mt-1 text-sm text-zinc-400">Admin akan menambah update tiap tahap produksi.</p>
            </div>
          ) : (
            <ol className="divide-y divide-zinc-100" role="list">
              {tracking.map((t, idx) => (
                <li key={t.id} className="relative py-5 px-5 sm:px-6 last:border-0">
                  <div className="flex gap-4">
                    <div className="relative flex shrink-0 items-start">
                      <div className="absolute left-1/2 top-0 -translate-x-1/2 h-full w-0.5 bg-zinc-200" aria-hidden="true" />
                      <span className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-3 transition-colors ${
                        idx === 0 ? "bg-gold border-gold" : "bg-white border-zinc-200"
                      }`}>
                        {idx === 0 && <Check className="h-4 w-4 text-ink" aria-hidden="true" />}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1 pt-1">
                      <p className="font-medium text-ink">{t.status}</p>
                      <p className="mt-0.5 text-sm text-zinc-500 flex items-center gap-2">
                        <span className="font-mono">{t.waktu?.toDate?.().toLocaleString("id-ID") ?? "-"}</span>
                      </p>
                      {t.keterangan && (
                        <p className="mt-1 text-sm text-zinc-600">{t.keterangan}</p>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      {/* Order Items */}
      <section aria-labelledby="items-heading" className="space-y-5">
        <header>
          <h2 id="items-heading" className="text-lg font-semibold text-ink flex items-center gap-2">
            <Package className="h-5 w-5 text-zinc-400" aria-hidden="true" />
            Item pesanan <span className="text-zinc-500 font-normal">({detail.length})</span>
          </h2>
        </header>

        <div className="rounded-xl border border-zinc-200 bg-white divide-y divide-zinc-100">
          {detail.length === 0 ? (
            <div className="p-8 text-center text-zinc-500">Belum ada item.</div>
          ) : (
            detail.map((d) => (
              <article key={d.id} className="p-5 md:p-6 hover:bg-cream/30 transition-colors">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <p className="font-medium text-ink">{namaProduk?.[d.id_produk] ?? `Produk #${d.id_produk.slice(0, 8)}`}</p>
                      <span className="text-sm font-medium text-ink bg-gold/20 px-2 py-0.5 rounded-full font-mono">
                        ×{d.jumlah} {d.jumlah === 1 ? "" : ""}
                      </span>
                    </div>
                    {d.spesifikasi && (
                      <p className="text-sm text-zinc-600 max-w-2xl">{d.spesifikasi}</p>
                    )}
                    <div className="mt-3 flex items-center gap-4 text-sm">
                      <span className="font-semibold text-ink font-mono">{formatRupiah(d.subtotal)}</span>
                    </div>
                  </div>
                </div>

                {(d.desain_url || d.catatan_desain) && (
                  <div className="mt-4 pt-4 border-t border-zinc-100">
                    <DesainCustomView url={d.desain_url} path={d.desain_path} catatan={d.catatan_desain} />
                  </div>
                )}
              </article>
            ))
          )}
        </div>
      </section>
    </DashboardShell>
  );
}

export default function CustomerOrderDetailPage() {
  return (
    <RequireRole allow={["customer"]}>
      <DetailInner />
    </RequireRole>
  );
}