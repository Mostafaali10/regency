import { SERVER_VERSION } from './config.js';

/**
 * What the deployment can scrape.
 *
 * Counters and one summary, written by hand: the exposition format is a dozen lines and a client
 * library would own a format this process has nothing else to say in. Everything here is
 * process-local, which is what a Prometheus counter is anyway: a scrape adds the processes up.
 */
type Labels = Record<string, string>;

type Series = { name: string; labels: Labels; value: number };

const counters = new Map<string, Series>();
const summaries = new Map<string, { name: string; labels: Labels; sum: number; count: number }>();
const gauges = new Map<string, Series>();

function sorted(labels: Labels): Labels {
  const out: Labels = {};
  for (const key of Object.keys(labels).sort()) {
    out[key] = labels[key]!;
  }
  return out;
}

function keyOf(name: string, labels: Labels): string {
  return `${name}{${Object.keys(labels)
    .sort()
    .map((key) => `${key}=${labels[key]}`)
    .join(',')}}`;
}

/** Add to a counter. A counter only ever goes up; a value that goes both ways is a gauge. */
export function increment(name: string, labels: Labels = {}, by = 1): void {
  const key = keyOf(name, labels);
  const existing = counters.get(key);
  if (existing) {
    existing.value += by;
    return;
  }
  counters.set(key, { name, labels: sorted(labels), value: by });
}

/** Record one observation of a value, exposed as `<name>_sum` and `<name>_count`. */
export function observe(name: string, value: number, labels: Labels = {}): void {
  const key = keyOf(name, labels);
  const existing = summaries.get(key);
  if (existing) {
    existing.sum += value;
    existing.count += 1;
    return;
  }
  summaries.set(key, { name, labels: sorted(labels), sum: value, count: 1 });
}

/** Set a value that can go up and down, such as the number of connections open right now. */
export function setGauge(name: string, value: number, labels: Labels = {}): void {
  gauges.set(keyOf(name, labels), { name, labels: sorted(labels), value });
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function labelText(labels: Labels): string {
  const keys = Object.keys(labels).sort();
  if (keys.length === 0) {
    return '';
  }
  return `{${keys.map((key) => `${key}="${escapeLabel(labels[key]!)}"`).join(',')}}`;
}

/** The whole registry in the Prometheus text exposition format, version 0.0.4. */
export function renderMetrics(): string {
  const lines: string[] = [
    '# HELP regency_build_info The version serving these metrics.',
    '# TYPE regency_build_info gauge',
    `regency_build_info{version="${escapeLabel(SERVER_VERSION)}"} 1`,
  ];

  // The first scrape must distinguish an idle server from an absent metric.
  if (!gauges.has(keyOf('regency_agent_connections_open', {}))) setGauge('regency_agent_connections_open', 0);
  if (![...counters.values()].some(row => row.name === 'regency_rate_limit_refusals_total')) {
    lines.push('# TYPE regency_rate_limit_refusals_total counter', 'regency_rate_limit_refusals_total 0');
  }

  const names = [
    ...new Set([...counters.values(), ...summaries.values(), ...gauges.values()].map((series) => series.name)),
  ].sort();

  for (const name of names) {
    const counterSeries = [...counters.values()].filter((series) => series.name === name);
    if (counterSeries.length > 0) {
      lines.push(`# TYPE ${name} counter`);
      for (const series of counterSeries) {
        lines.push(`${name}${labelText(series.labels)} ${series.value}`);
      }
    }

    const gaugeSeries = [...gauges.values()].filter((series) => series.name === name);
    if (gaugeSeries.length > 0) {
      lines.push(`# TYPE ${name} gauge`);
      for (const series of gaugeSeries) {
        lines.push(`${name}${labelText(series.labels)} ${series.value}`);
      }
    }

    const summarySeries = [...summaries.values()].filter((series) => series.name === name);
    if (summarySeries.length > 0) {
      lines.push(`# TYPE ${name} summary`);
      for (const series of summarySeries) {
        lines.push(`${name}_sum${labelText(series.labels)} ${series.sum}`);
        lines.push(`${name}_count${labelText(series.labels)} ${series.count}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Tests only. A scrape asserts on one case's traffic, and the suite shares a process with every
 * other file that made requests.
 */
export function resetMetrics(): void {
  counters.clear();
  summaries.clear();
  gauges.clear();
}
