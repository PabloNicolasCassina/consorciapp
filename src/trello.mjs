export const claimLists = [
  { status: 'nuevo', name: 'Nuevos', previous: 'Lista de tareas' },
  { status: 'pendiente_autorizacion', name: 'Espera autorización' },
  { status: 'en_atencion', name: 'En atención', previous: 'En proceso' },
  { status: 'esperando_cliente', name: 'Espera al cliente' },
  { status: 'resuelto', name: 'Resueltos', previous: 'Hecho' },
];
export const priorityLabels = [
  { priority: 'normal', name: 'Prioridad normal', color: 'green' },
  { priority: 'alta', name: 'Prioridad alta', color: 'orange' },
  { priority: 'critica', name: 'Prioridad crítica', color: 'red' },
];

export function trelloMap(variable, keys, env = process.env) {
  if (!env[variable]) return null;
  try {
    const map = JSON.parse(env[variable]);
    if (!map || keys.some(key => !/^[a-f0-9]{24}$/.test(map[key]))) throw new Error();
    return map;
  } catch { throw new Error(`Configuración inválida de ${variable}`); }
}

export async function trelloRequest(path, { method = 'GET', body } = {}) {
  const response = await fetch(`https://api.trello.com/1${path}`, {
    method,
    headers: {
      Authorization: `OAuth oauth_consumer_key="${process.env.TRELLO_KEY}", oauth_token="${process.env.TRELLO_TOKEN}"`,
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: body ? new URLSearchParams(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Trello rechazó la operación (HTTP ${response.status}). Revisá credenciales y permisos.`);
  return response.json();
}
