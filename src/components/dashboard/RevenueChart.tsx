"use client";

import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { TrendingDown, TrendingUp } from "lucide-react";
import { formatRupiah } from "@/lib/estimasi";
import type { WithDocId } from "@/lib/db";
import type { Order } from "@/types/firestore";
import {
  ChartContainer,
  ChartTooltipContent,
  ChartLegendContent,
} from "@/components/ui/chart";

interface RevenueChartProps {
  orders: WithDocId<Order>[];
  loading?: boolean;
}

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
  "Jul", "Ags", "Sep", "Okt", "Nov", "Des",
];

const CHART_CONFIG = {
  pemasukan: { label: "Pemasukan", color: "var(--color-moon-blue)" },
};

const AXIS_FORMATTER = new Intl.NumberFormat("id-ID", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const SKELETON_BAR_HEIGHTS = [38, 62, 46, 74, 56, 88] as const;

export function RevenueChart({ orders, loading = false }: RevenueChartProps) {
  const summary = useMemo(() => {
    const now = new Date();
    const months = new Map<string, { date: Date; value: number }>();

    for (let i = 5; i >= 0; i -= 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      months.set(key, { date, value: 0 });
    }

    for (const order of orders) {
      if (order.status_order === "dibatalkan") continue;

      const date = order.tgl_order?.toDate?.();
      if (!date || Number.isNaN(date.getTime())) continue;

      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      const month = months.get(key);
      if (month) month.value += order.total_harga || 0;
    }

    const data = Array.from(months.values(), ({ date, value }) => ({
      month: `${MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}`,
      value,
    }));
    const total = data.reduce((sum, month) => sum + month.value, 0);
    const firstHalf = data.slice(0, 3).reduce((sum, month) => sum + month.value, 0);
    const secondHalf = data.slice(3).reduce((sum, month) => sum + month.value, 0);
    const trend = secondHalf > firstHalf ? "up" : secondHalf < firstHalf ? "down" : "flat";

    return { data, total, trend };
  }, [orders]);

  return (
    <section
      aria-labelledby="owner-revenue-heading"
      className="mt-7 rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm sm:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2
            id="owner-revenue-heading"
            className="text-base font-bold tracking-tight text-moon-ink sm:text-lg"
          >
            Pemasukan per bulan
          </h2>
          <p className="mt-1 text-xs text-zinc-500">
            6 bulan terakhir, tidak termasuk order dibatalkan
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:items-end">
          {!loading && summary.total > 0 && (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 sm:justify-end">
              <span className="text-xs font-medium text-zinc-500">Total</span>
              <span className="text-xl font-bold text-moon-ink">
                {formatRupiah(summary.total)}
              </span>
              {summary.trend !== "flat" && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold">
                  {summary.trend === "up" ? (
                    <TrendingUp className="h-3.5 w-3.5 text-green-600" aria-hidden="true" />
                  ) : (
                    <TrendingDown className="h-3.5 w-3.5 text-moon-pink" aria-hidden="true" />
                  )}
                  <span className={summary.trend === "up" ? "text-green-700" : "text-moon-pink"}>
                    {summary.trend === "up" ? "Naik" : "Turun"} dibanding 3 bulan sebelumnya
                  </span>
                </span>
              )}
            </div>
          )}

          {loading && (
            <span className="animate-pulse text-xs font-medium text-zinc-500">
              Memuat…
            </span>
          )}

          <ChartContainer config={CHART_CONFIG} className="sm:flex sm:justify-end">
            <ChartLegendContent seriesKeys={["pemasukan"]} />
          </ChartContainer>
        </div>
      </div>

      {loading ? (
        <div className="mt-8 grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3" aria-hidden="true">
          <div className="h-44 animate-pulse rounded bg-zinc-100" />
          <div className="flex h-44 items-end justify-around gap-2">
            {SKELETON_BAR_HEIGHTS.map((height, index) => (
              <div
                key={index}
                className="w-full max-w-12 animate-pulse rounded-t-md bg-zinc-100"
                style={{ height: `${height}%` }}
              />
            ))}
          </div>
        </div>
      ) : summary.total === 0 ? (
        <div className="mt-6 rounded-2xl bg-zinc-50 px-5 py-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-moon-blue/10 text-moon-blue">
            <TrendingUp className="h-6 w-6" aria-hidden="true" />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-moon-ink">
            Belum ada pemasukan
          </h3>
          <p className="mx-auto mt-1 max-w-xs text-sm text-zinc-500">
            Order pertama yang tercatat akan muncul di grafik ini.
          </p>
        </div>
      ) : (
        <div
          className="mt-7"
          role="group"
          aria-label={`Grafik pemasukan enam bulan terakhir. Total ${formatRupiah(summary.total)}.`}
        >
          <ChartContainer config={CHART_CONFIG} className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={summary.data}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="revenue-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-pemasukan)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--color-pemasukan)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--color-zinc-200)" strokeDasharray="3 5" />
                <XAxis
                  dataKey="month"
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
                  tickFormatter={(value: number) => AXIS_FORMATTER.format(value)}
                  tick={{ fill: "var(--color-zinc-500)", fontSize: 10 }}
                />
                <Tooltip content={<ChartTooltipContent valueFormatter={formatRupiah} />} />
                <Bar
                  dataKey="value"
                  fill="url(#revenue-fill)"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </ChartContainer>
        </div>
      )}
    </section>
  );
}
