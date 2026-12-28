#!/bin/zsh
cd "${0:A:h}"
runtime="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
if [[ ! -x "$runtime" ]]; then
  runtime="$(command -v node)"
fi
if [[ -z "$runtime" ]]; then
  print 'Necesitás Node.js 24 o superior para abrir Consorcio.'
  read '?Presioná Enter para cerrar.'
  exit 1
fi
print 'Abrí http://localhost:3211 en el navegador.'
print 'Para detener la presentación, presioná Ctrl+C.'
exec "$runtime" scripts/run.mjs demo
