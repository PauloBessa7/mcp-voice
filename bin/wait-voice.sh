#!/bin/sh
# Espera uma fala do usuário para a sessão do Claude e a imprime ao receber.
# Uso: wait-voice.sh <session_id>   (rodar em segundo plano: o Claude acorda quando este comando termina)
# Porta: MCP_VOICE_HOOKS_PORT (padrão 5111).

SESSION="$1"
if [ -z "$SESSION" ]; then
  echo "uso: wait-voice.sh <session_id>" >&2
  exit 2
fi

PORT="${MCP_VOICE_HOOKS_PORT:-5111}"
URL="http://localhost:${PORT}/api/wait-utterance"
BODY_FILE="$(mktemp "${TMPDIR:-/tmp}/wait-voice.XXXXXX")" || exit 1
trap 'rm -f "$BODY_FILE"' EXIT INT TERM

FAIL_START=0
FAIL_LIMIT="${WAIT_VOICE_FAIL_SECONDS:-30}"

while :; do
  CODE="$(curl -s -m 60 -G -o "$BODY_FILE" -w '%{http_code}' --data-urlencode "session=${SESSION}" --data-urlencode "timeout=50" "$URL" 2>/dev/null)"
  case "$CODE" in
    200)
      node -e 'try{const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(r.formatted||"")+"\n")}catch(e){process.exit(1)}' "$BODY_FILE" && exit 0
      sleep 2
      ;;
    204)
      FAIL_START=0
      ;;
    410)
      # sessão excluída pela página de voz: sai sem tentar de novo
      echo "Sessão excluída pela página de voz; waiter encerrado. Um novo Stop hook pode iniciar outro."
      exit 0
      ;;
    *)
      NOW="$(date +%s)"
      [ "$FAIL_START" -eq 0 ] && FAIL_START="$NOW"
      if [ $((NOW - FAIL_START)) -ge "$FAIL_LIMIT" ]; then
        echo "Servidor de voz inacessível na porta ${PORT} há mais de ${FAIL_LIMIT}s; waiter encerrado. Reinicie o waiter quando o servidor voltar." >&2
        echo "Servidor de voz inacessível (porta ${PORT}); waiter encerrado."
        exit 1
      fi
      sleep 2
      ;;
  esac
done
