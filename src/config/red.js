import dns from 'node:dns';
import net from 'node:net';

// Conexiones salientes (Telegram) en redes con IPv6 roto.
// api.telegram.org resuelve a IPv4 e IPv6. En una red que anuncia IPv6 pero no lo enruta, Node
// intentaba primero la dirección IPv6 (orden "verbatim" del DNS) y, con "happy eyeballs", solo daba
// 250 ms a cada intento: si ninguno conectaba a tiempo, el polling fallaba con
// "EFATAL: AggregateError" aunque `curl -4` respondiera. Aquí se fija lo mismo que
// NODE_OPTIONS="--dns-result-order=ipv4first --network-family-autoselection-attempt-timeout=2000":
// - IPv4 primero al resolver nombres;
// - 2 s por intento antes de pasar a la otra familia (IPv6 sigue disponible como respaldo).
// Debe cargarse antes de crear el bot: server.js lo importa primero y telegram.service.js también,
// así aplica igual a los scripts y pruebas que usen Telegram sin pasar por server.js.
export const ORDEN_DNS = 'ipv4first';
export const INTENTO_POR_FAMILIA_MS = 2000;

dns.setDefaultResultOrder(ORDEN_DNS);
net.setDefaultAutoSelectFamilyAttemptTimeout(INTENTO_POR_FAMILIA_MS);
