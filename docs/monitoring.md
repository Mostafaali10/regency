# Monitoring and alerts

The server says three things about itself: it is alive, it can reach its database, and what it has
been doing. The first two are for the proxy and the deploy; the third is for whoever is on call.

## The endpoints

| Endpoint | Answers | Used by |
| --- | --- | --- |
| `GET /api/health`, `GET /health` | `200 {ok:true, version}`. No database access, so it cannot fail for a reason the database caused | the load balancer, a container healthcheck |
| `GET /api/health/ready` | `200` with `database: "connected"`, or `503` with `database: "disconnected"` | readiness, and the `RegencyNotReady` alert through the blackbox exporter |
| `GET /metrics` | the Prometheus text format, version 0.0.4 | the scrape |

## Who may read `/metrics`

- **`METRICS_TOKEN` set:** the request must carry `Authorization: Bearer <token>`. This is the
  setting a real deployment uses, because the scraper is usually another host.
- **`METRICS_TOKEN` unset:** the numbers are served only to the machine itself; anything else gets
  `403 E_METRICS_LOCAL_ONLY`. Route names, status codes and how busy each one is describe the
  product's shape, and a beta should not publish that by accident.

The token is compared in constant time and is not logged.

## The series

| Series | Type | Labels | Means |
| --- | --- | --- | --- |
| `regency_build_info` | gauge | `version` | the version answering the scrape |
| `regency_http_requests_total` | counter | `method`, `route`, `status` | requests answered, by route template and exact status code |
| `regency_http_request_duration_ms` | summary | `route` | `_sum` and `_count`, so an average is `sum/count` over any window |
| `regency_rate_limit_refusals_total` | counter | `namespace` | refusals by the rate limiter, per limiter |
| `regency_agent_connections_total` | counter | — | agent sockets that authenticated |
| `regency_agent_disconnects_total` | counter | — | agent sockets that closed |
| `regency_agent_connections_open` | gauge | — | paired machines connected right now |

Two things to know when reading them:

- **The route label is the template, never the URL.** `/dashboard/devices/:id`, not
  `/dashboard/devices/9f1c…`. A query string is never part of a label, and `/metrics` does not
  count itself.
- **The numbers are process-local.** Two processes behind one proxy each answer with their own
  counters, and a scrape that hits both sums them, which is what a Prometheus counter is for. A
  value that would be wrong when added up belongs in a gauge, not a counter.

## Scrape configuration

```yaml
scrape_configs:
  - job_name: regency
    metrics_path: /metrics
    authorization:
      credentials: <METRICS_TOKEN>
    static_configs:
      - targets: ['regency:3001']

  # Readiness is a probe, not a metric the server exposes about itself: the answer has to come
  # from outside, or a wedged process reports itself healthy.
  - job_name: regency-ready
    metrics_path: /probe
    params:
      module: [http_2xx]
    static_configs:
      - targets: ['http://regency:3001/api/health/ready']
    relabel_configs:
      - source_labels: [__address__]
        target_label: __param_target
      - target_label: __address__
        replacement: blackbox-exporter:9115
```

## The rules, and what each one asks a person to do

`infra/alerts/regency.rules.yml` holds them. Each annotation names the action, not just the symptom.

| Alert | Fires when | What it means |
| --- | --- | --- |
| `RegencyDown` | the scrape fails for 2m | the process is gone; every paired machine is offline with it |
| `RegencyNotReady` | readiness fails for 5m | the process is up and cannot reach PostgreSQL; sign-in and every tool call fail |
| `RegencyServerErrors` | more than 2% of responses are 5xx for 10m | a route is failing; the request log names it |
| `RegencyRateLimitStorm` | more than one refusal a second for 10m | someone is hammering the unauthenticated endpoints |
| `RegencySlowRequests` | the average request takes over 500 ms for 10m | usually the database, and it shows here before it shows as errors |
| `RegencyNoAgentsConnected` | no agent socket for 15m | either every machine is asleep or the channel is refusing them |

## Checking a deployment by hand

```bash
BASE_URL=https://app.example.com METRICS_TOKEN=... ./infra/scripts/check-metrics.sh
```

It fetches the scrape, fails naming any series the rules use that is missing, then checks readiness.
Run it after a deploy: an image that shipped without the metrics route would otherwise leave the
alerts with nothing to fire on, which looks exactly like a quiet, healthy service.
