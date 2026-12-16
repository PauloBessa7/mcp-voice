#!/bin/sh
# Configure este comando na barra de status da sessão de voz do Claude Code.
PAYLOAD=$(cat)
# Redireciona os três descritores para que o processo de status não espere o curl.
printf '%s' "$PAYLOAD" | curl -s -m 1 -H 'Content-Type: application/json' --data-binary @- \
  "http://localhost:${MCP_VOICE_HOOKS_PORT:-5111}/api/statusline" >/dev/null 2>&1 &
printf '%s' "$PAYLOAD" | node -e '
let raw = "";
process.stdin.on("data", c => raw += c);
process.stdin.on("end", () => {
  let p = {}; try { p = JSON.parse(raw); } catch {}
  const w = p?.rate_limits?.five_hour;
  const parts = ["🎙 voz"];
  if (typeof w?.used_percentage === "number" && w.used_percentage >= 0 && w.used_percentage <= 100)
    parts.push("5h: " + w.used_percentage.toLocaleString("pt-BR", {maximumFractionDigits: 1}) + "%");
  if (typeof w?.resets_at === "number" && w.resets_at > 0 && !isNaN(new Date(w.resets_at * 1000).getTime()))
    parts.push("reinicia " + new Date(w.resets_at * 1000).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit"}));
  console.log(parts.join(" · "));
});'
