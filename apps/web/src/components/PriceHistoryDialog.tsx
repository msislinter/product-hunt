import { useQuery } from '@tanstack/react-query';
import { ExternalLink, TrendingDown } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../lib/api';
import { formatEur, formatRawPrice, formatShortDate } from '../lib/format';
import { Dialog } from './ui';

export function PriceHistoryDialog({
  offerId,
  offerTitle,
  offerUrl,
  onClose,
}: {
  offerId: string | null;
  offerTitle?: string;
  offerUrl?: string;
  onClose: () => void;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['offer-price-history', offerId],
    queryFn: () => api.getOfferPriceHistory(offerId!),
    enabled: Boolean(offerId),
  });

  const history = data?.history ?? [];
  const chartData = history
    .filter((h) => h.priceEur !== null)
    .map((h) => ({
      date: formatShortDate(h.recordedAt),
      priceEur: h.priceEur!,
    }));

  const firstPrice = chartData[0]?.priceEur ?? null;
  const latestPrice = chartData[chartData.length - 1]?.priceEur ?? null;
  const priceDelta =
    firstPrice !== null && latestPrice !== null
      ? latestPrice - firstPrice
      : null;

  return (
    <Dialog
      open={Boolean(offerId)}
      onClose={onClose}
      title="Listing price history"
      description={offerTitle ?? data?.offer.title}
      maxWidthClass="max-w-xl"
    >
      {isLoading ? (
        <div className="py-10 text-center text-xs text-[var(--color-muted)]">
          Loading recorded price points…
        </div>
      ) : history.length === 0 ? (
        <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-rule-2)] py-8 text-center text-xs text-[var(--color-muted)]">
          No recorded price snapshots yet for this listing.
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-3.5 py-2.5 text-xs">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[var(--color-muted)]">Current price</span>
              <span className="font-mono-num text-sm font-semibold text-[var(--color-ink)]">
                {formatEur(latestPrice)}
              </span>
            </div>
            {priceDelta !== null && priceDelta !== 0 && (
              <div
                className={
                  priceDelta < 0
                    ? 'font-mono-num inline-flex items-center gap-1 font-medium text-[var(--color-deal)]'
                    : 'font-mono-num font-medium text-[var(--color-warn)]'
                }
              >
                {priceDelta < 0 && <TrendingDown className="h-3.5 w-3.5" />}
                <span>
                  {priceDelta > 0 ? '+' : ''}
                  {formatEur(priceDelta)} since first seen
                </span>
              </div>
            )}
            {(offerUrl || data?.offer.url) && (
              <a
                href={offerUrl || data?.offer.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]"
              >
                <span>Open ad</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          {chartData.length > 1 && (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={chartData}
                  margin={{ top: 8, right: 12, bottom: 4, left: 0 }}
                >
                  <CartesianGrid
                    vertical={false}
                    stroke="var(--color-rule)"
                    strokeWidth={1}
                  />
                  <XAxis
                    dataKey="date"
                    tick={{
                      fontSize: 11,
                      fill: 'var(--color-muted)',
                      fontFamily: 'var(--font-mono)',
                    }}
                    axisLine={{ stroke: 'var(--color-rule)' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{
                      fontSize: 11,
                      fill: 'var(--color-muted)',
                      fontFamily: 'var(--font-mono)',
                    }}
                    tickFormatter={(v) => `€${v}`}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <Tooltip
                    formatter={(value: number) => [formatEur(value), 'Price']}
                    contentStyle={{
                      borderRadius: '6px',
                      borderColor: 'var(--color-rule-2)',
                      backgroundColor: 'var(--color-surface)',
                      fontSize: '12px',
                      fontFamily: 'var(--font-mono)',
                    }}
                  />
                  <Line
                    type="stepAfter"
                    dataKey="priceEur"
                    stroke="var(--color-deal)"
                    strokeWidth={2}
                    dot={{ r: 3.5, fill: 'var(--color-deal)', strokeWidth: 0 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}

          <div className="max-h-56 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-rule)]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-muted)]">
                <tr>
                  <th className="px-3 py-2 font-medium">Recorded</th>
                  <th className="px-3 py-2 text-right font-medium">EUR</th>
                  <th className="px-3 py-2 text-right font-medium">Original</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-rule)]">
                {history.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-[var(--color-paper-2)]"
                  >
                    <td className="font-mono-num px-3 py-1.5 text-[var(--color-ink-2)]">
                      {formatShortDate(row.recordedAt)}
                    </td>
                    <td className="font-mono-num px-3 py-1.5 text-right font-medium text-[var(--color-ink)]">
                      {formatEur(row.priceEur)}
                    </td>
                    <td className="font-mono-num px-3 py-1.5 text-right text-[var(--color-muted)]">
                      {formatRawPrice(row.priceRaw, row.currency) ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Dialog>
  );
}
