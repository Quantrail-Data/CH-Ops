#!/bin/sh
# Sends spans with "exception" events to the collector as OTLP JSON, for the
# Exceptions page. Every 4th root span has a link to the root span before it.
hex() {
  od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'
}
count=0
last_trace=""
last_span=""
while true; do
  count=$((count + 1))
  trace=$(hex 16)
  root=$(hex 8)
  child=$(hex 8)
  now=$(date +%s)
  start="${now}000000000"
  end="${now}400000000"
  order=$((100000 + count))
  if [ $((count % 2)) -eq 0 ]; then
    type="TimeoutError"
    message="call to \\\"inventory\\\" timed out after $((1000 + count % 5 * 500)) ms"
  else
    type="UpstreamError"
    message="upstream returned 503 for order ${order}"
  fi
  links="[]"
  if [ $((count % 4)) -eq 1 ] && [ -n "$last_trace" ]; then
    links="[{\"traceId\":\"${last_trace}\",\"spanId\":\"${last_span}\",\"attributes\":[{\"key\":\"link.reason\",\"value\":{\"stringValue\":\"retry\"}}]}]"
  fi
  body=$(cat <<JSON
{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"orders"}}]},
 "scopeSpans":[{"scope":{"name":"chops-e2e"},"spans":[
  {"traceId":"${trace}","spanId":"${root}","name":"POST /orders","kind":2,
   "startTimeUnixNano":"${start}","endTimeUnixNano":"${end}",
   "attributes":[{"key":"http.route","value":{"stringValue":"/orders"}}],
   "links":${links},"status":{"code":2,"message":"${type}"}},
  {"traceId":"${trace}","spanId":"${child}","parentSpanId":"${root}","name":"reserve stock","kind":3,
   "startTimeUnixNano":"${start}","endTimeUnixNano":"${end}",
   "events":[{"timeUnixNano":"${start}","name":"exception","attributes":[
     {"key":"exception.type","value":{"stringValue":"${type}"}},
     {"key":"exception.message","value":{"stringValue":"${message}"}},
     {"key":"exception.stacktrace","value":{"stringValue":"${type}: ${message}\\n    at reserve (stock.go:42)\\n    at handle (orders.go:88)"}}]}],
   "status":{"code":2}}]}]}]}
JSON
)
  curl -s -o /dev/null -X POST -H "Content-Type: application/json" --data "$body" http://otel-router:4318/v1/traces || true
  last_trace=$trace
  last_span=$root
  sleep 3
done
