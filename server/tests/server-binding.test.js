const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const dotenv = require('dotenv');
const express = require('express');
const mongoose = require('mongoose');

function startServer(t, host) {
  const serverModule = require.resolve('../src/server');
  const listeners = process.listeners('unhandledRejection');
  // Isolate startup from the local dotenv file and any inherited MongoDB URI.
  t.mock.method(dotenv, 'config', () => ({}));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  const connect = t.mock.method(mongoose, 'connect', async () => {
    throw new Error('Database connection is disabled during startup tests');
  });
  delete process.env.MONGODB_URI;
  delete process.env.HOST;
  if (host) process.env.HOST = host;
  process.env.PORT = '0';

  const { server } = require(serverModule);
  t.after(async () => {
    if (server?.listening) {
      await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
    for (const listener of process.listeners('unhandledRejection')) {
      if (!listeners.includes(listener)) process.removeListener('unhandledRejection', listener);
    }
    delete require.cache[serverModule];
    delete process.env.HOST;
    delete process.env.PORT;
  });
  return { server, connect };
}

test('backend binds IPv4 loopback and reports not_configured without a MongoDB URI', async t => {
  const { server, connect } = startServer(t, '127.0.0.1');
  await once(server, 'listening');
  const { address, family, port } = server.address();
  assert.equal(address, '127.0.0.1');
  assert.equal(family, 'IPv4');
  const response = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.database.status, 'not_configured');
  assert.equal(connect.mock.callCount(), 0);
});

test('with HOST unset, the configured port is passed to listen without a host', t => {
  // Check the default call without opening a wildcard listener.
  const listen = t.mock.method(express.application, 'listen', () => undefined);
  const { connect } = startServer(t);
  assert.equal(listen.mock.callCount(), 1);
  const [port, host, callback] = listen.mock.calls[0].arguments;
  assert.equal(port, '0');
  assert.equal(host, undefined);
  assert.equal(typeof callback, 'function');
  assert.equal(connect.mock.callCount(), 0);
});
