# Illustrative: shows the shape of the call. Replace the placeholders for your project.

curl -X POST "$K9O_BASE_URL/@$K9O_PROJECT/functions/pagerduty_trigger_incident/invoke" \
  -H "Authorization: Bearer $K9O_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "payload": {
    "summary": "Checkout error rate is high",
    "source": "<source-name>",
    "severity": "critical",
    "dedupKey": "<dedup-key>"
  }
}'
