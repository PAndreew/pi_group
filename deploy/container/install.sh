#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

keys=(INSTALL_PI INSTALL_CLAUDE PACK_OFFICE PACK_TYPESCRIPT PACK_SCIPY PACK_CHROMIUM PACK_BLENDER)
labels=('Pi (ChatGPT/Codex or API keys)' 'Claude Code (Claude subscription or API keys)' 'Office and data' 'TypeScript and tsx' 'Scientific Python (SciPy)' 'Chromium and Playwright Core' 'Blender (CPU)')
values=(1 1 1 0 0 0 0)
config=.bundle.env
if [[ -f $config ]]; then
  while IFS='=' read -r key value; do
    for i in "${!keys[@]}"; do
      if [[ $key == "${keys[i]}" && $value =~ ^[01]$ ]]; then values[i]=$value; fi
    done
  done < "$config"
fi
case ${1:-} in
  --help|-h) echo 'Usage: install.sh [--defaults | --help]'; exit 0 ;;
  --defaults) ;;
  '')
    command -v whiptail >/dev/null || { echo 'Install whiptail for the checklist, or use --defaults.' >&2; exit 1; }
    options=()
    for i in "${!keys[@]}"; do
      state=OFF; if [[ ${values[i]} == 1 ]]; then state=ON; fi
      options+=("${keys[i]}" "${labels[i]}" "$state")
    done
    selected=$(whiptail --title 'Beezy container preview (trusted users only)' --checklist \
      'Always included: Beezy, Python, uv, Git and file tools. Use Space to toggle; choose at least one harness.' \
      21 83 8 "${options[@]}" --separate-output 3>&1 1>&2 2>&3) || exit 1
    for i in "${!keys[@]}"; do
      values[i]=0
      if grep -Fxq -- "${keys[i]}" <<< "$selected"; then values[i]=1; fi
    done ;;
  *) echo 'Unknown option. See --help.' >&2; exit 2 ;;
esac
[[ ${values[0]} == 1 || ${values[1]} == 1 ]] || { echo 'Select Pi, Claude Code, or both.' >&2; exit 2; }
echo 'Trusted users only: sessions share the container with Beezy and are not isolated from one another.'
command -v docker >/dev/null && docker compose version >/dev/null || { echo 'Docker with the Compose plugin is required.' >&2; exit 1; }

tmp=$(mktemp .bundle.XXXXXX)
trap 'rm -f -- "$tmp"' EXIT
for i in "${!keys[@]}"; do
  unset "${keys[i]}" # Ambient variables must not override the checklist.
  printf '%s=%s\n' "${keys[i]}" "${values[i]}"
done > "$tmp"
docker compose --env-file "$tmp" up -d --build --wait
mv -- "$tmp" "$config"
printf 'Open http://localhost:%s. On first install, find the generated admin password in local Compose logs.\n' "${BEEZY_PORT:-8787}"
