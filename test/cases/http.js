'use strict'
const slow = require('../slowfunc')
const http = require('http')

module.exports = function start () {
  const server = http.createServer(function (req, res) {
    slow()
    res.end('hello world')
  })

  server.listen(0, 'localhost', function () {
    const addr = server.address()
    const host = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address
    http.get(`http://${host}:${addr.port}/some-url`, function (res) {
      res.resume()
      res.once('end', server.close.bind(server))
    })
  })
}
