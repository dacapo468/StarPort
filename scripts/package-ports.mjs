import { connect, createServer } from 'node:net';

async function loopbackListener(port) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port });
    const finish = occupied => { socket.destroy(); resolve(occupied); };
    socket.setTimeout(800, () => finish(true));
    socket.once('connect', () => finish(true));
    socket.once('error', error => finish(error.code !== 'ECONNREFUSED'));
  });
}

async function free(port, host) {
  // Windows can permit both wildcard and loopback binds on the same port.
  // Probe first so we can avoid a wildcard listener and its firewall prompt.
  if (process.platform === 'win32') {
    if (await loopbackListener(port)) return false;
    host = '127.0.0.1';
  }
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', error => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false);
      else reject(error);
    });
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

export async function choosePort({ preferred, explicit, getHealth, freePort = free }) {
  if (!Number.isInteger(preferred) || preferred < 1 || preferred > 65534) {
    throw Error('HARNESS_HUB_PORT must be between 1 and 65534 (the mobile port is the next port).');
  }
  const limit = explicit ? preferred : Math.min(65534, preferred + 64);
  for (let port = preferred; port <= limit; port++) {
    if (await getHealth(port)) return port;
    if (await freePort(port, '0.0.0.0') && await freePort(port + 1, '0.0.0.0')) return port;
  }
  throw Error(`Starport ports starting at ${preferred}/${preferred + 1} are occupied. Set HARNESS_HUB_PORT to a free port pair.`);
}
