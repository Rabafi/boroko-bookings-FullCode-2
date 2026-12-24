// Local diagnostic packaging must not download tools or contact release services.
const net = require('node:net')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const input = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (typeof input === 'string' && (input.startsWith('\\\\.\\pipe\\') || input.startsWith('/'))) return connect.apply(this, args)
  if (input && typeof input === 'object' && typeof input.path === 'string') return connect.apply(this, args)
  throw new Error('Network access is disabled for local installer qualification.')
}
