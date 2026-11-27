"use client";

import {
  createContext,
  useContext,
  type CSSProperties,
  type ReactNode,
} from "react";

export type ChartConfig = Record<
  string,
  {
    label: string;
    color: string;
  }
>;

type ChartTooltipItem = {
  color?: string;
  dataKey?: string | number;
  name?: string | number;
  value?: number | string;
  payload?: {
    tooltipLabel?: unknown;
  };
};

const ChartConfigContext = createContext<ChartConfig | null>(null);

function useChartConfig() {
  const config = useContext(ChartConfigContext);
  if (!config) {
    throw new Error("Komponen chart harus berada di dalam ChartContainer.");
  }
  return config;
}

export function ChartContainer({
  config,
  children,
  className = "",
}: {
  config: ChartConfig;
  children: ReactNode;
  className?: string;
}) {
  const styles = Object.fromEntries(
    Object.entries(config).map(([key, series]) => [
      `--color-${key}`,
      series.color,
    ]),
  ) as CSSProperties;

  return (
    <ChartConfigContext.Provider value={config}>
      <div className={`relative w-full ${className}`} style={styles}>
        {children}
      </div>
    </ChartConfigContext.Provider>
  );
}

export function ChartTooltipContent({
  active,
  payload,
  label,
  valueFormatter,
}: {
  active?: boolean;
  payload?: readonly ChartTooltipItem[];
  label?: ReactNode;
  valueFormatter?: (value: number) => string;
}) {
  const config = useChartConfig();

  if (!active || !payload?.length) return null;

  const tooltipLabel = payload[0]?.payload?.tooltipLabel;

  return (
    <div className="min-w-40 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm shadow-lg">
      <p className="mb-2 font-semibold text-moon-ink">
        {typeof tooltipLabel === "string" ? tooltipLabel : label}
      </p>
      <div className="space-y-1.5">
        {payload.map((item) => {
          const key = String(item.dataKey ?? item.name ?? "");
          const series = config[key];
          const value =
            typeof item.value === "number"
              ? valueFormatter?.(item.value) ?? item.value.toLocaleString("id-ID")
              : item.value;

          return (
            <div key={key} className="flex items-center justify-between gap-5">
              <span className="flex items-center gap-2 text-zinc-600">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: series?.color ?? item.color }}
                />
                {series?.label ?? String(item.name ?? key)}
              </span>
              <span className="font-semibold tabular-nums text-moon-ink">
                {value}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ChartLegendContent({ seriesKeys }: { seriesKeys: string[] }) {
  const config = useChartConfig();

  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legenda grafik">
      {seriesKeys.map((key) => {
        const series = config[key];
        if (!series) return null;

        return (
          <li key={key} className="flex items-center gap-2 text-xs text-zinc-600">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: series.color }}
            />
            {series.label}
          </li>
        );
      })}
    </ul>
  );
}
