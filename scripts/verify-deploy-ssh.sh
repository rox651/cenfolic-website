#!/usr/bin/env bash
set -euo pipefail

for variable in SSH_HOST SSH_PORT SSH_USER; do
  if [[ -z "${!variable:-}" ]]; then
    echo "::error::$variable secret is empty" >&2
    exit 1
  fi
done

# Keep the existing host-key enrollment; never disable SSH host-key checking.
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
known_hosts="$HOME/.ssh/known_hosts"
scan_file="$(mktemp)"
trap 'rm -f "$scan_file"' EXIT
keys_ready=false
max_attempts=3

for ((attempt=1; attempt<=max_attempts; attempt++)); do
  echo "SSH verification attempt $attempt/$max_attempts"
  if [[ "$keys_ready" == false ]]; then
    if timeout -k 2s 25s ssh-keyscan -T 20 -p "$SSH_PORT" -H "$SSH_HOST" > "$scan_file" && [[ -s "$scan_file" ]]; then
      cat "$scan_file" >> "$known_hosts"
      chmod 600 "$known_hosts"
      keys_ready=true
    else
      echo "::warning::SSH host-key scan failed (attempt $attempt)"
    fi
  fi

  if [[ "$keys_ready" == true ]]; then
    if timeout -k 2s 45s ssh -p "$SSH_PORT" \
      -o BatchMode=yes \
      -o StrictHostKeyChecking=yes \
      -o ConnectTimeout=20 \
      -o ServerAliveInterval=15 \
      -o ServerAliveCountMax=2 \
      "$SSH_USER@$SSH_HOST" "pwd"; then
      echo "SSH connection verified"
      exit 0
    else
      echo "::warning::SSH verification failed (attempt $attempt)"
    fi
  fi

  if (( attempt < max_attempts )); then
    sleep "$((attempt * 2))"
  fi
done

# Diagnostic only, after the required SSH operation has failed.
echo "SSH verification exhausted; checking TCP connectivity for diagnosis" >&2
timeout -k 2s 8s nc -vz -w 5 "$SSH_HOST" "$SSH_PORT" || true
echo "::error::Unable to verify SSH after $max_attempts attempts" >&2
exit 1
