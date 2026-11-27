"use client";

import { useEffect, useState } from "react";
import { Calculator } from "lucide-react";
import { RequireRole } from "@/components/AuthGuard";
import { DashboardShell } from "@/components/dashboard/Shell";
import {
  DashboardHero,
  EmptyCard,
  FilterPills,
  OrderCard,
  StatLink,
} from "@/components/dashboard/widgets";
import { RevenueChart } from "@/components/dashboard/RevenueChart";
import { Stat } from "@/components/ui";
import { listDetailByOrderIds, subscribeOrdersRecent, type WithDocId } from "@/lib/db";
import { ringkasNamaProduk, usePelangganMap, useProdukMap } from "@/hooks/useLookup";
import { formatRupiah, formatTanggal } from "@/lib/estimasi";
import type { Order } from "@/types/firestore";

const FILTERS = [
  "semua",
  "menunggu",
  "diproses",
  "produksi",
  "selesai",
  "dibatalkan",
] as const;

function OwnerInner() {
  const [orders, setOrders] = useState<WithDocId<Order>[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("semua");
  const [loaded, setLoaded] = useState(false);
  const [ringkasan, setRingkasan] = useState<Record<string, string[]>>({});
  const namaPelanggan = usePelangganMap();
  const namaProduk = useProdukMap();

  useEffect(() => {
    const unsub = subscribeOrdersRecent(
      50,
      (rows) => {
        setOrders(rows);
        setLoaded(true);
      },
      () => setLoaded(true),
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    if (orders.length === 0) return;
    listDetailByOrderIds(orders.map((o) => o.id))
      .then((rows) => {
        const m: Record<string, string[]> = {};
        for (const d of rows) (m[d.id_order] ??= []).push(d.id_produk);
        setRingkasan(m);
      })
      .catch(() => {});
  }, [orders]);

  const filtered =
    filter === "semua" ? orders : orders.filter((o) => o.status_order === filter);
  const counts: Record<string, number> = { semua: orders.length };
  for (const f of FILTERS) {
    if (f !== "semua") counts[f] = orders.filter((o) => o.status_order === f).length;
  }

  const omzet = orders
    .filter((o) => o.status_order !== "dibatalkan")
    .reduce((s, o) => s + (o.total_harga || 0), 0);

  return (
    <DashboardShell role="owner" title="Dashboard" contain="6xl">
      <DashboardHero
        eyebrow="Dashboard owner"
        title="Pantau omzet & produksi"
        desc="Read-only. Untuk update produksi, hubungi admin."
      />

      <section aria-label="Ringkasan dashboard" className="mt-6">
        <div className="grid gap-4 md:grid-cols-3 md:gap-5">
          <Stat
            label="Omzet (non-batal)"
            value={formatRupiah(omzet)}
            accent="blue"
          />
          <Stat label="Order terpantau" value={orders.length} accent="yellow" />
          <StatLink
            href="/owner/estimasi"
            label="Estimasi pendapatan"
            value="Lihat"
            accent="pink"
            icon={Calculator}
          />
        </div>
      </section>

      <RevenueChart orders={orders} loading={!loaded} />

      <section aria-labelledby="owner-orders-heading" className="mt-8">
        <div className="flex flex-col gap-3 border-b border-zinc-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2
              id="owner-orders-heading"
              className="text-lg font-bold tracking-tight text-moon-ink sm:text-xl"
            >
              Order terbaru
            </h2>
            <p className="mt-1 text-sm text-zinc-500">
              Maksimal 50 pesanan terakhir. Pilih pesanan untuk melihat detail.
            </p>
          </div>
          <p className="text-sm font-medium text-zinc-500">
            {filtered.length} dari {orders.length} order
          </p>
        </div>

        <div className="mt-4">
          <FilterPills
            options={FILTERS}
            value={filter}
            counts={counts}
            onChange={setFilter}
          />
        </div>

        {!loaded ? (
          <div
            className="mt-5 grid gap-4 lg:grid-cols-2 xl:grid-cols-3"
            aria-hidden="true"
          >
            {Array.from({ length: 6 }, (_, index) => (
              <div
                key={index}
                className="rounded-2xl border border-zinc-200 bg-white p-5"
              >
                <div className="h-4 w-3/4 animate-pulse rounded-full bg-moon-yellow/20" />
                <div className="mt-3 h-3 w-1/2 animate-pulse rounded-full bg-zinc-100" />
                <div className="mt-4 h-3 w-full animate-pulse rounded-full bg-zinc-100" />
                <div className="mt-2 h-10 w-full animate-pulse rounded-xl bg-zinc-100" />
                <div className="mt-3 h-3 w-1/3 animate-pulse rounded-full bg-zinc-100" />
              </div>
            ))}
            <span className="sr-only">Memuat order…</span>
          </div>
        ) : (
          <div className="mt-5 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {filtered.map((o) => (
              <OrderCard
                key={o.id}
                href={`/owner/orders/${o.id}`}
                title={namaPelanggan[o.id_pelanggan] ?? "Memuat…"}
                status={o.status_order}
                paymentStatus={o.status_pembayaran}
                summary={`${ringkasNamaProduk(ringkasan[o.id], namaProduk)} · #${o.id.slice(0, 8)}`}
                dateLabel="Dipesan pada"
                date={formatTanggal(o.tgl_order)}
                totalLabel="Total Harga"
                total={formatRupiah(o.total_harga)}
              />
            ))}
            {filtered.length === 0 && (
              <div className="col-span-full">
                <EmptyCard>
                  {orders.length === 0 ? (
                    <>Belum ada order.</>
                  ) : (
                    <>Tidak ada order berstatus “{filter}”.</>
                  )}
                </EmptyCard>
              </div>
            )}
          </div>
        )}
      </section>
    </DashboardShell>
  );
}

export default function OwnerPage() {
  return (
    <RequireRole allow={["owner"]}>
      <OwnerInner />
    </RequireRole>
  );
}
