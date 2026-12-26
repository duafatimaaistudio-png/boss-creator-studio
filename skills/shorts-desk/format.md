# Timed brief

Save UTF-8 JSON. Times are integer milliseconds. This tiny fixture has invented story timings and no analytics. Set timing to "measured" only for actual timings. Use a separate cue for each line.

```json
{
  "title": "What If Rain Fell Up?",
  "description": "A runaway puddle leaves a souvenir.",
  "timing": "draft",
  "scenes": [
    {"start_ms": 100, "end_ms": 2010, "line": "My puddle flew away.", "shot": "Tilt up from dry boots."},
    {"start_ms": 2100, "end_ms": 4360, "line": "It left me a rainbow.", "shot": "Push in on the laces."}
  ]
}
```

Optional retention is an object with source and window strings and a samples list of pairs [time_ms, percent]. Provide at least two points in increasing time order. Percentages above 100 are possible with replays. The largest raw interval drop depends on the sampling interval. Compare like windows and similar intervals. Do not add sample metrics to a real brief.

Optional comparison accepts sequential numbered SRT with comma milliseconds, one blank line between cues and no positioning tags. Wrapped lines and extra spaces are normalized. The report flags any timing or wording difference. Output captions always come from the brief. The command returns 0 for a valid export, 2 for invalid input, and 3 when a comparison needs revision.
