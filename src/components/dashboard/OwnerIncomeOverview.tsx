"use client";

import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CircleDollarSign, ShoppingBag, TrendingUp } from "lucide-react";
import { ChartContainer, ChartLegendContent, ChartTooltipContent } from "@/components/ui/chart";
import { Stat } from "@/components/ui";
import { formatRupiah } from "@/lib/estimasi";
import type { WithDocId } from "@/lib/db";
import type { Order, PerkiraanHarga } from "@/types/firestore";

type Period = "daily" | "weekly" | "monthly";

interface IncomePoint {
  key: string;
  label: string;
  tooltipLabel: string;
  actual: number;
  estimated: number;
}

const PERIOD_OPTIONS: { value: Period; label: string; rangeLabel: string }[] = [
  { value: "daily", label: "Harian", rangeLabel: "14 hari terakhir" },
  { value: "weekly", label: "Mingguan", rangeLabel: "8 minggu terakhir" },
  { value: "monthly", label: "Bulanan", rangeLabel: "6 bulan terakhir" },
];

const CHART_CONFIG = {
  actual: { label: "Pendapatan aktual", color: "var(--color-moon-blue)" },
  estimated: { label: "Estimasi pendapatan", color: "var(--color-moon-pink)" },
};

const AXIS_CURRENCY = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  notation: "compact",
  maximumFractionDigits: 1,
});

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function weekStart(date: Date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

function makePoint(start: Date, period: Period): IncomePoint {
  const end = new Date(start);
  const labelOptions: Intl.DateTimeFormatOptions =
    period === "monthly"
      ? { month: "short" }
      : { day: "numeric", month: "short" };

  if (period === "daily") {
    return {
      key: dateKey(start),
      label: start.toLocaleDateString("id-ID", labelOptions),
      tooltipLabel: start.toLocaleDateString("id-ID", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      }),
      actual: 0,
      estimated: 0,
    };
  }

  if (period === "weekly") {
    end.setDate(end.getDate() + 6);
    return {
      key: dateKey(start),
      label: start.toLocaleDateString("id-ID", labelOptions),
      tooltipLabel: `${start.toLocaleDateString("id-ID", { day: "numeric", month: "short" })} – ${end.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}`,
      actual: 0,
      estimated: 0,
    };
  }

  return {
    key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`,
    label: start.toLocaleDateString("id-ID", labelOptions),
    tooltipLabel: start.toLocaleDateString("id-ID", {
      month: "long",
      year: "numeric",
    }),
    actual: 0,
    estimated: 0,
  };
}

function getPoints(period: Period, now: Date) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (period === "daily") {
    return Array.from({ length: 14 }, (_, index) => {
      const start = new Date(today);
      start.setDate(today.getDate() - 13 + index);
      return makePoint(start, period);
    });
  }

  if (period === "weekly") {
    const currentWeek = weekStart(today);
    return Array.from({ length: 8 }, (_, index) => {
      const start = new Date(currentWeek);
      start.setDate(currentWeek.getDate() - (7 - index) * 7);
      return makePoint(start, period);
    });
  }

  return Array.from({ length: 6 }, (_, index) =>
    makePoint(new Date(today.getFullYear(), today.getMonth() - 5 + index, 1), period),
  );
}

function getPointKey(date: Date, period: Period) {
  if (period === "daily") return dateKey(date);
  if (period === "weekly") return dateKey(weekStart(date));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function toDate(value: { toDate?: () => Date } | null | undefined) {
  const date = value?.toDate?.();
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

export function OwnerIncomeOverview({
  estimates,
  orders,
  convertedEstimateIds,
  loading,
}: {
  estimates: WithDocId<PerkiraanHarga>[];
  orders: WithDocId<Order>[];
  convertedEstimateIds: Set<string>;
  loading: boolean;
}) {
  const [period, setPeriod] = useState<Period>("monthly");
  const periodOption = PERIOD_OPTIONS.find((option) => option.value === period)!;

  const summary = useMemo(() => {
    const points = getPoints(period, new Date());
    const pointsByKey = new Map(points.map((point) => [point.key, point]));
    let potential = 0;
    let hasRecords = false;

    for (const estimate of estimates) {
      const date = toDate(estimate.tanggal);
      if (!date) continue;
      const point = pointsByKey.get(getPointKey(date, period));
      if (!point) continue;

      point.estimated += estimate.total_estimasi || 0;
      hasRecords = true;
      if (!convertedEstimateIds.has(estimate.id)) {
        potential += estimate.total_estimasi || 0;
      }
    }

    for (const order of orders) {
      if (order.status_order === "dibatalkan") continue;
      const date = toDate(order.tgl_order);
      if (!date) continue;
      const point = pointsByKey.get(getPointKey(date, period));
      if (!point) continue;

      point.actual += order.total_harga || 0;
      hasRecords = true;
    }

    return {
      points,
      actual: points.reduce((sum, point) => sum + point.actual, 0),
      estimated: points.reduce((sum, point) => sum + point.estimated, 0),
      potential,
      hasRecords,
    };
  }, [estimates, orders, convertedEstimateIds, period]);

  return (
    <section aria-labelledby="owner-income-heading" className="mt-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="owner-income-heading"
            className="text-lg font-bold tracking-tight text-moon-ink sm:text-xl"
          >
            Ringkasan pendapatan
          </h2>
          <p className="mt-1 text-sm text-zinc-500">
            Pendapatan aktual dibanding estimasi pada periode terpilih.
          </p>
        </div>
        <div
          className="flex w-full rounded-xl border border-zinc-200 bg-white p-1 sm:w-auto"
          role="group"
          aria-label="Filter periode pendapatan"
        >
          {PERIOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={period === option.value}
              onClick={() => setPeriod(option.value)}
              className={`min-h-10 flex-1 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-moon-blue sm:flex-none ${
                period === option.value
                  ? "bg-moon-ink text-white"
                  : "text-zinc-600 hover:bg-zinc-100 hover:text-moon-ink"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="mt-5 grid gap-4 sm:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 3 }, (_, index) => (
            <div
              key={index}
              className="h-28 animate-pulse rounded-2xl border border-zinc-200 bg-white"
            />
          ))}
          <div className="h-80 animate-pulse rounded-2xl border border-zinc-200 bg-white sm:col-span-3" />
          <span className="sr-only">Memuat ringkasan pendapatan…</span>
        </div>
      ) : (
        <>
          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <Stat
              label="Pendapatan aktual"
              value={formatRupiah(summary.actual)}
              accent="blue"
              icon={<CircleDollarSign className="h-4 w-4" aria-hidden="true" />}
            />
            <Stat
              label="Estimasi pendapatan"
              value={formatRupiah(summary.estimated)}
              accent="pink"
              icon={<TrendingUp className="h-4 w-4" aria-hidden="true" />}
            />
            <Stat
              label="Potensi belum dikonversi"
              value={formatRupiah(summary.potential)}
              accent="yellow"
              icon={<ShoppingBag className="h-4 w-4" aria-hidden="true" />}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-zinc-500">
            <p>{periodOption.rangeLabel}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <p>
                {convertedEstimateIds.size} dari {estimates.length} estimasi
                terhubung ke pesanan aktif.
              </p>
              <p>
                Berdasarkan maksimal 50 estimasi dan 50 pesanan terbaru.
              </p>
            </div>
          </div>

          <section
            aria-label="Grafik perbandingan pendapatan"
            className="mt-5 rounded-2xl border border-zinc-200 bg-white p-4 shadow-[0_1px_2px_rgba(10,10,10,0.05)] sm:p-6"
          >
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-moon-ink">
                  Aktual dan estimasi
                </h3>
                <p className="mt-1 text-xs text-zinc-500">
                  {periodOption.rangeLabel}
                </p>
              </div>
              <ChartContainer config={CHART_CONFIG}>
                <ChartLegendContent seriesKeys={["actual", "estimated"]} />
              </ChartContainer>
            </div>

            {summary.hasRecords ? (
              <ChartContainer
                config={CHART_CONFIG}
                className="h-64 sm:h-80"
              >
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={summary.points}
                    margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                    accessibilityLayer
                  >
                    <defs>
                      <linearGradient id="income-actual-fill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-actual)" stopOpacity={0.2} />
                        <stop offset="95%" stopColor="var(--color-actual)" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="income-estimated-fill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-estimated)" stopOpacity={0.14} />
                        <stop offset="95%" stopColor="var(--color-estimated)" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid
                      vertical={false}
                      stroke="var(--color-zinc-200)"
                      strokeDasharray="3 5"
                    />
                    <XAxis
                      dataKey="label"
                      axisLine={false}
                      tickLine={false}
                      tickMargin={10}
                      minTickGap={20}
                      tick={{ fill: "var(--color-zinc-500)", fontSize: 11 }}
                    />
                    <YAxis
                      width={72}
                      axisLine={false}
                      tickLine={false}
                      tickMargin={8}
                      tickFormatter={(value: number) => AXIS_CURRENCY.format(value)}
                      tick={{ fill: "var(--color-zinc-500)", fontSize: 10 }}
                    />
                    <Tooltip
                      content={
                        <ChartTooltipContent valueFormatter={formatRupiah} />
                      }
                      cursor={{
                        stroke: "var(--color-zinc-300)",
                        strokeDasharray: "4 4",
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="estimated"
                      stroke="var(--color-estimated)"
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      fill="url(#income-estimated-fill)"
                      activeDot={{ r: 4, strokeWidth: 2 }}
                    />
                    <Area
                      type="monotone"
                      dataKey="actual"
                      stroke="var(--color-actual)"
                      strokeWidth={2.5}
                      fill="url(#income-actual-fill)"
                      activeDot={{ r: 4, strokeWidth: 2 }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </ChartContainer>
            ) : (
              <div className="flex h-64 items-center justify-center rounded-xl bg-zinc-50 px-5 text-center sm:h-80">
                <div>
                  <p className="text-sm font-semibold text-moon-ink">
                    Belum ada data pada periode ini
                  </p>
                  <p className="mt-1 text-sm text-zinc-500">
                    Coba pilih periode lain untuk melihat pendapatan.
                  </p>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
